package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/stats"
)

func writeJSONStatus(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func normalizeCanonicalMAC(raw string) (string, error) {
	hw, err := net.ParseMAC(strings.TrimSpace(raw))
	if err != nil || len(hw) != 6 {
		return "", fmt.Errorf("invalid mac")
	}
	return fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x", hw[0], hw[1], hw[2], hw[3], hw[4], hw[5]), nil
}

func containsMAC(macs []string, mac string) bool {
	for _, m := range macs {
		canon, err := normalizeCanonicalMAC(m)
		if err == nil && canon == mac {
			return true
		}
	}
	return false
}

func (a *API) identityMismatch(id int64) *stats.IdentityMismatch {
	if a == nil || a.Stats == nil {
		return nil
	}
	return a.Stats.Mismatches.Get(id)
}

func (a *API) GetDeviceIdentityMismatch(w http.ResponseWriter, r *http.Request) {
	if !a.requireView(w, r) {
		return
	}
	id, err := strconvParseID(chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, "invalid device id", http.StatusBadRequest)
		return
	}
	mm := a.identityMismatch(id)
	if mm == nil {
		http.Error(w, "identity mismatch not found", http.StatusNotFound)
		return
	}
	writeJSON(w, mm)
}

func (a *API) LearnDeviceMAC(w http.ResponseWriter, r *http.Request) {
	if !a.requireEdit(w, r) {
		return
	}
	claims := getClaims(r)
	if claims == nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	id, err := strconvParseID(chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, "invalid device id", http.StatusBadRequest)
		return
	}

	var req struct {
		NewMAC string `json:"new_mac"`
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}

	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()

	var oldMAC, ipAddr, role, hostname sql.NullString
	var parentID sql.NullInt64
	err = tx.QueryRowContext(r.Context(), `
		SELECT lower(mac), host(ip_address), role, hostname, parent_id
		FROM devices
		WHERE id = $1
		FOR UPDATE`, id).Scan(&oldMAC, &ipAddr, &role, &hostname, &parentID)
	if err == sql.ErrNoRows {
		http.Error(w, "device not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	mm := a.identityMismatch(id)
	if mm == nil {
		writeJSONStatus(w, http.StatusConflict, map[string]any{
			"error":   "identity_mismatch_not_recorded",
			"message": "refresh the device to capture the observed replacement MAC before learning it",
		})
		return
	}
	expectedMAC, observedIP, observed := mm.ExpectedMAC, mm.ObservedIP, mm.ObservedMACs
	oldCanon, err := normalizeCanonicalMAC(oldMAC.String)
	if err != nil {
		writeJSONStatus(w, http.StatusConflict, map[string]any{"error": "current_device_mac_invalid"})
		return
	}
	expectedCanon, err := normalizeCanonicalMAC(expectedMAC)
	if err != nil || expectedCanon != oldCanon {
		writeJSONStatus(w, http.StatusConflict, map[string]any{
			"error":        "identity_mismatch_stale",
			"expected_mac": expectedMAC,
			"current_mac":  oldMAC.String,
		})
		return
	}
	if observedIP != ipAddr.String {
		writeJSONStatus(w, http.StatusConflict, map[string]any{
			"error":       "identity_mismatch_ip_changed",
			"observed_ip": observedIP,
			"current_ip":  ipAddr.String,
		})
		return
	}

	newMAC := strings.TrimSpace(req.NewMAC)
	if newMAC == "" && len(observed) == 1 {
		newMAC = observed[0]
	}
	newCanon, err := normalizeCanonicalMAC(newMAC)
	if err != nil {
		http.Error(w, "invalid new_mac", http.StatusBadRequest)
		return
	}
	if newCanon == oldCanon {
		writeJSONStatus(w, http.StatusConflict, map[string]any{"error": "new_mac_matches_current_mac"})
		return
	}
	if !containsMAC(observed, newCanon) {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{
			"error":         "new_mac_not_observed",
			"new_mac":       newCanon,
			"observed_macs": observed,
		})
		return
	}

	var conflictID int64
	var conflictHost, conflictIP sql.NullString
	err = tx.QueryRowContext(r.Context(), `
		SELECT id, hostname, host(ip_address)
		FROM devices
		WHERE lower(mac) = $1 AND id <> $2
		LIMIT 1`, newCanon, id).Scan(&conflictID, &conflictHost, &conflictIP)
	if err == nil {
		writeJSONStatus(w, http.StatusConflict, map[string]any{
			"error":      "observed_mac_already_exists",
			"device_id":  conflictID,
			"hostname":   conflictHost.String,
			"ip_address": conflictIP.String,
		})
		return
	}
	if err != sql.ErrNoRows {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	effectiveRole := strings.ToLower(strings.TrimSpace(role.String))
	if effectiveRole != "ap" && effectiveRole != "sta" {
		if parentID.Valid {
			effectiveRole = "sta"
		} else {
			effectiveRole = "ap"
		}
	}

	if _, err := tx.ExecContext(r.Context(), `
		UPDATE devices
		SET mac = $2, updated_at = NOW()
		WHERE id = $1`, id, newCanon); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	childParentRefsUpdated := int64(0)
	if effectiveRole == "ap" {
		res, err := tx.ExecContext(r.Context(), `
			UPDATE devices
			SET parent_mac = $1, updated_at = NOW()
			WHERE parent_mac = $2`, newCanon, oldCanon)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		childParentRefsUpdated, _ = res.RowsAffected()
	}

	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		if effectiveRole == "sta" {
			reason = "sta_replaced"
		} else {
			reason = "ap_replaced"
		}
	}
	change := fmt.Sprintf("learned replacement MAC: old=%s new=%s reason=%s", oldCanon, newCanon, reason)
	if _, err := tx.ExecContext(r.Context(), `INSERT INTO changelog (device_mac, change, "user") VALUES ($1, $2, $3)`, newCanon, change, claims.UserID); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	if err := a.Stats.Mismatches.CommitIfCurrent(*mm, tx.Commit); errors.Is(err, stats.ErrIdentityChanged) {
		writeJSONStatus(w, http.StatusConflict, map[string]any{"error": "identity_mismatch_stale"})
		return
	} else if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	a.Stats.RemoveByMAC(oldCanon)
	if a.WSHub != nil {
		a.WSHub.BroadcastStatsUpdate(int(id), newCanon, ipAddr.String, map[string]any{
			"id":                id,
			"mac":               newCanon,
			"old_mac":           oldCanon,
			"role":              effectiveRole,
			"status":            "unknown",
			"db_status":         "unknown",
			"status_reason":     "",
			"db_status_reason":  "",
			"identity_mismatch": nil,
			"online":            false,
		})
	}
	if a.Poller != nil {
		_ = a.Poller.RefreshDeviceByID(id)
	}

	writeJSON(w, map[string]any{
		"ok":                        true,
		"device_id":                 id,
		"old_mac":                   oldCanon,
		"new_mac":                   newCanon,
		"ip_address":                ipAddr.String,
		"hostname":                  hostname.String,
		"role":                      effectiveRole,
		"child_parent_refs_updated": childParentRefsUpdated,
		"observed_at":               mm.ObservedAt,
	})
}

func strconvParseID(raw string) (int64, error) {
	id, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || id <= 0 {
		return 0, fmt.Errorf("invalid id")
	}
	return id, nil
}

func (a *API) attachIdentityMismatch(device map[string]any, deviceID int64) {
	if device == nil {
		return
	}
	mac, _ := device["mac"].(string)
	if mm := a.identityMismatch(deviceID); mm != nil && strings.EqualFold(mm.ExpectedMAC, mac) && mm.ObservedIP == device["ip_address"] {
		device["identity_mismatch"] = mm
	}
}

func (a *API) attachIdentityMismatches(devices []map[string]any) {
	for _, device := range devices {
		switch id := device["id"].(type) {
		case int64:
			a.attachIdentityMismatch(device, id)
		case int:
			a.attachIdentityMismatch(device, int64(id))
		}
	}
}
