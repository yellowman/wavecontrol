package poller

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/lib/pq"
	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/websocket"
)

// A failed AP poll cannot establish the status of its dependent stations.
func (p *Poller) updateChildrenStatus(apID int64, parentStatus string) {
	status, reason := stats.MissingPeerStatus(stats.DeviceStatus(parentStatus))
	rows, err := p.db.Query(`
		SELECT id, COALESCE(lower(mac), ''), COALESCE(host(ip_address), ''), COALESCE(site_id, 0)
		FROM devices
		WHERE parent_id = $1
		  AND role = 'sta' AND NOT managed
	`, apID)
	if err != nil {
		p.logDebug("updateChildrenStatus: failed to load children of AP %d: %v", apID, err)
		return
	}
	defer rows.Close()

	count := 0
	for rows.Next() {
		var id int64
		var mac, ip string
		var siteID int
		if err := rows.Scan(&id, &mac, &ip, &siteID); err != nil {
			p.logDebug("updateChildrenStatus: scan child of AP %d: %v", apID, err)
			continue
		}
		p.store.BindIdentityByMAC(mac, ip, int(id), siteID)
		_, changed := p.store.SetStatusByMACChanged(mac, ip, status, reason, "", false)
		if changed && p.wsHub != nil {
			p.wsHub.BroadcastDeviceUpdate(int(id), ip, map[string]any{
				"id": id, "online": false, "status": status, "db_status": status, "status_reason": reason,
			})
		}
		count++
	}
	if err := rows.Err(); err != nil {
		p.logDebug("updateChildrenStatus: iterate children of AP %d: %v", apID, err)
	}
	if count > 0 {
		p.logDebug("updateChildrenStatus: updated live state for %d children of AP %d to '%s'", count, apID, status)
	}
}

// AF60 models speak the Wave API. Check the reported firmware family
// before using the broad AF model fallback for older airFiber radios.
func peerPlatform(flavor, model, parentPlatform string) string {
	if platform := firmwarePlatform(flavor); platform != "" {
		return platform
	}
	model = strings.ReplaceAll(strings.ReplaceAll(strings.ToLower(model), "-", ""), " ", "")
	switch {
	case strings.HasPrefix(model, "af60"), strings.Contains(model, "airfiber60"):
		return "wave"
	case strings.HasPrefix(model, "af5xhd"), strings.Contains(model, "airfiber5xhd"):
		return "ltu"
	case strings.HasPrefix(model, "af"), strings.Contains(model, "airfiber"):
		return "airmax"
	case parentPlatform != "":
		return parentPlatform
	default:
		return "wave"
	}
}

// Only durable identity and configuration belong here. An AP can omit any
// descriptive field for a poll, and two stations can report the same IP.
type stationFields struct {
	ip, hostname, model, platform, flavor, firmware, ssid string
}

func (old stationFields) changed(next stationFields) bool {
	return next.ip != "" && old.ip != next.ip ||
		next.hostname != "" && old.hostname != next.hostname ||
		next.model != "" && old.model != next.model ||
		next.platform != "" && old.platform != next.platform ||
		next.flavor != "" && old.flavor != next.flavor ||
		next.firmware != "" && old.firmware != next.firmware ||
		next.ssid != "" && old.ssid != next.ssid
}

func (old stationFields) changedNetwork(next stationFields) bool {
	return old.ssid != "" && next.ssid != "" && old.ssid != next.ssid
}

func (p *Poller) updateSTAsInDB(apID int64, peers []*stats.PeerStats, ipChanges map[string]string) {
	// Get AP's MAC, site_id, SSID and platform for inheritance
	var apMAC sql.NullString
	var apSiteID sql.NullInt64
	var apSSID sql.NullString
	var apPlatform sql.NullString
	if err := p.db.QueryRow(`
		SELECT lower(mac), site_id, ssid, platform FROM devices WHERE id = $1
	`, apID).Scan(&apMAC, &apSiteID, &apSSID, &apPlatform); err != nil {
		p.logDebug("Cannot load inventory for AP %d: %v", apID, err)
		return
	}
	if apMAC.Valid && apMAC.String != "" {
		apMAC.String = stats.NormalizeMAC(apMAC.String)
	}

	// Track associated peer MACs for this poll so we can mark missing STAs offline.
	peerMACs := make([]string, 0, len(peers))

	for _, peer := range peers {
		// MAC is authoritative - skip peers without MAC
		if peer == nil {
			continue
		}

		// Normalize MAC for consistent lookup
		peerMAC := stats.NormalizeMAC(peer.MAC)
		if peerMAC == "" {
			continue
		}
		peerMACs = append(peerMACs, peerMAC)

		// The live reverse index can change ownership without a database IP
		// change. Compare the candidate with inventory before writing.
		newIP := ipChanges[peerMAC]

		// Extract flavor/platform from raw firmware when available.
		// Wave peers often report a clean firmwareVersion ("vX.Y.Z....") which
		// does NOT include the flavor prefix (gmc/mgmp/gmp). Keep using the clean
		// version for display/storage, but detect flavor from the full string.
		fwDetect := peer.Firmware
		if peer.FirmwareFull != "" {
			fwDetect = peer.FirmwareFull
		}
		flavor := extractFlavor(fwDetect)
		platform := peerPlatform(flavor, peer.Model, apPlatform.String)

		// Check if device exists - lookup by MAC
		var existingID sql.NullInt64
		var existingParentID sql.NullInt64
		var existingParentMAC sql.NullString
		var existingSiteID sql.NullInt64
		var existingRole sql.NullString
		var saved stationFields

		const lookupStation = `
			SELECT id, parent_id, lower(parent_mac), site_id, role,
				COALESCE(host(ip_address), ''), COALESCE(hostname, ''), COALESCE(model, ''),
				COALESCE(platform, ''), COALESCE(flavor, ''), COALESCE(firmware, ''), COALESCE(ssid, '')
			FROM devices WHERE lower(mac) = $1
		`
		err := p.db.QueryRow(lookupStation, peerMAC).Scan(&existingID, &existingParentID, &existingParentMAC, &existingSiteID, &existingRole,
			&saved.ip, &saved.hostname, &saved.model, &saved.platform, &saved.flavor, &saved.firmware, &saved.ssid)
		if existingParentMAC.Valid && existingParentMAC.String != "" {
			existingParentMAC.String = stats.NormalizeMAC(existingParentMAC.String)
		}

		if err == nil {
			// Device exists in DB

			// Seed memory store from DB if needed (important after restart)
			// If DB has a valid management IP that the store doesn't have, use it
			storeIP := p.store.GetIPByMAC(peerMAC)
			if saved.ip != "" && storeIP == "" {
				// DB has IP, store doesn't - seed from DB if it passes filter
				if p.isAllowedIP(saved.ip) {
					if p.store.SetIPForMAC(peerMAC, saved.ip) {
						p.logDebug("STA %s: seeded memory store with DB IP %s", peerMAC, saved.ip)
					}
				}
			}

			// Check for role or SSID change
			//
			// Safety: never demote or re-parent a device already known as an AP based only on
			// being seen as a "peer" under some other device. We have seen cases where a STA
			// poll can erroneously surface its AP as a peer, and this logic would otherwise
			// convert the AP into a STA (creating parent loops and causing the AP to stop being
			// directly polled).
			existingRoleNorm := stats.NormalizeRole(existingRole.String)
			if existingRole.Valid && existingRoleNorm == "ap" {
				siteID := 0
				if existingSiteID.Valid {
					siteID = int(existingSiteID.Int64)
				}
				p.store.BindIdentityByMAC(peerMAC, saved.ip, int(existingID.Int64), siteID)
				// Defensive cleanup: APs should never have a parent relationship.
				if existingParentID.Valid || (existingParentMAC.Valid && existingParentMAC.String != "") {
					dbExecIgnoreCtx(p.db, dbCtxForMAC(peerMAC, peer.IP, "ap_peer_clear_parent", existingID.Int64), `
						UPDATE devices SET parent_id = NULL, parent_mac = NULL WHERE id = $1
					`, existingID.Int64)
				}
				p.logDebug("Ignoring STA association for %s: device is role=ap in DB (possible loop)", peerMAC)
				continue
			}

			apChanged := existingParentID.Valid && existingParentID.Int64 != apID
			staHost := saved.ip
			if newIP != "" {
				staHost = newIP
			}
			next := stationFields{
				ip:       newIP,
				hostname: truncateForDB("hostname", staHost, existingID.Int64, peer.Hostname, 128),
				model:    truncateForDB("model", staHost, existingID.Int64, peer.Model, 32),
				platform: truncateForDB("platform", staHost, existingID.Int64, platform, 16),
				flavor:   truncateForDB("flavor", staHost, existingID.Int64, flavor, 16),
				firmware: truncateForDB("firmware", staHost, existingID.Int64, peer.Firmware, 128),
				ssid:     truncateForDB("ssid", staHost, existingID.Int64, apSSID.String, 64),
			}

			// A missing SSID provides no evidence that a station moved. Keep
			// the explicit site unless a real role or network change occurs.
			clearSite := !existingParentID.Valid || saved.changedNetwork(next)
			site := existingSiteID
			if clearSite {
				site = sql.NullInt64{}
			} else if !site.Valid {
				site = apSiteID
			}
			effectiveSiteID := int(site.Int64)
			var updateErr error
			if saved.changed(next) || !existingParentID.Valid || apChanged || existingParentMAC.String != apMAC.String ||
				existingRole.String != "sta" || site != existingSiteID {
				_, updateErr = dbExecCtx(p.db, dbCtxForMAC(peerMAC, staHost, "sta_update", existingID.Int64), `
					UPDATE devices SET
						ip_address = COALESCE(NULLIF($1, '')::inet, ip_address),
						hostname = COALESCE(NULLIF($2, ''), hostname),
						model = COALESCE(NULLIF($3, ''), model),
						platform = COALESCE(NULLIF($4, ''), platform),
						flavor = COALESCE(NULLIF($5, ''), flavor),
						firmware = COALESCE(NULLIF($6, ''), firmware),
						parent_id = $7,
						parent_mac = $8,
						ssid = COALESCE(NULLIF($9, ''), ssid),
						site_id = CASE WHEN $10 THEN NULL ELSE COALESCE(site_id, $11) END,
						role = 'sta'
					WHERE id = $12 AND lower(mac) = $13 AND role IS DISTINCT FROM 'ap'
				`, next.ip, next.hostname, next.model, next.platform, next.flavor, next.firmware,
					apID, apMAC.String, next.ssid, clearSite, apSiteID, existingID.Int64, peerMAC)
			}

			if updateErr == nil {
				p.store.BindIdentityByMAC(peerMAC, staHost, int(existingID.Int64), effectiveSiteID)
				p.store.SetStatusByMAC(peerMAC, staHost, stats.StatusOnline, "", "", true)
			} else {
				p.logDebug("Failed to update discovered STA %s: %v", peerMAC, updateErr)
			}

			// Broadcast AP change via WebSocket so UI updates hierarchy
			if updateErr == nil && apChanged && p.wsHub != nil && existingID.Valid {
				p.wsHub.Broadcast(websocket.Message{
					Type: websocket.MsgDeviceUpdate,
					// Use the effective STA host IP (management IP if filtered) so the
					// client can reliably match the device row.
					DeviceIP:  staHost,
					Timestamp: time.Now().Unix(),
					Data: map[string]any{
						"id":         existingID.Int64,
						"parent_id":  apID,
						"parent_mac": apMAC.String,
					},
				})
			}
		} else if errors.Is(err, sql.ErrNoRows) {
			// New device - get the effective IP from the store
			// (which has already applied management prefix filtering)
			effectiveIP := p.store.GetIPByMAC(peerMAC)

			// When management prefixes are configured, NEVER insert a new device with an
			// untrusted/non-management IP. This is explicitly required by the
			// "Management IP Prefixes" behavior documented in README/SPEC.
			ipToStore := effectiveIP
			if ipToStore == "" {
				if len(p.cfgSnapshot().mgmtPrefixes) > 0 {
					// Peer-reported IP is either empty or outside allowed management ranges.
					// Skip inserting this STA until we learn a valid management IP.
					p.logDebug("Auto-discovered new STA: %s has no management-prefix IP (peer reported %q); skipping insert", peerMAC, peer.IP)
					continue
				}
				// No prefixes configured (backward compatible): accept any peer IP.
				ipToStore = peer.IP
			}
			if ipToStore == "" {
				p.logDebug("Auto-discovered new STA: %s has no usable IP; skipping insert", peerMAC)
				continue
			}

			staHost := ipToStore
			// Truncate DB-bound fields to schema limits
			hostname := truncateForDBMAC("hostname", staHost, peerMAC, peer.Hostname, 128)
			model := truncateForDBMAC("model", staHost, peerMAC, peer.Model, 32)
			fw := truncateForDBMAC("firmware", staHost, peerMAC, peer.Firmware, 128)
			plat := truncateForDBMAC("platform", staHost, peerMAC, platform, 16)
			flv := truncateForDBMAC("flavor", staHost, peerMAC, flavor, 16)
			ssid := ""
			if apSSID.Valid {
				ssid = apSSID.String
			}
			ssid = truncateForDBMAC("ssid", staHost, peerMAC, ssid, 64)

			// Another worker can discover the same station after our lookup.
			// Let the winning insert stand and reconcile on the next poll.
			var newID int64
			ctx := dbCtxForMAC(peerMAC, staHost, "sta_insert", 0)
			err = dbQueryRowCtx(p.db, ctx, `
				INSERT INTO devices (mac, ip_address, hostname, model, platform, flavor, firmware, parent_id, parent_mac, ssid, site_id, role, alertable, last_seen)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'sta', FALSE, NOW())
				ON CONFLICT (mac) DO NOTHING
				RETURNING id
			`, []any{&newID}, peerMAC, ipToStore, hostname, model, plat, flv, fw, apID, apMAC.String, ssid, apSiteID)
			if err != nil {
				if !errors.Is(err, sql.ErrNoRows) {
					p.logDebug("Failed to insert STA %s: %v", peerMAC, err)
				}
				continue
			}

			effectiveSiteID := 0
			if apSiteID.Valid {
				effectiveSiteID = int(apSiteID.Int64)
			}
			p.store.BindIdentityByMAC(peerMAC, staHost, int(newID), effectiveSiteID)
			p.store.SetStatusByMAC(peerMAC, staHost, stats.StatusOnline, "", "", true)

			// Only a new device needs a full inventory refresh.
			if p.wsHub != nil {
				p.wsHub.Broadcast(websocket.Message{
					Type:      websocket.MsgDeviceAdd,
					DeviceIP:  staHost,
					Timestamp: time.Now().Unix(),
					Data: map[string]any{
						"id":         newID,
						"mac":        peerMAC,
						"ip_address": staHost,
						"hostname":   hostname,
						"model":      model,
						"platform":   plat,
						"firmware":   fw,
						"parent_id":  apID,
						"parent_mac": apMAC.String,
						"status":     "online",
					},
				})
			}
		} else {
			// Lookup failed for reasons other than "no rows". Log with context and skip insert.
			logDBExecError(dbCtxForMAC(peerMAC, peer.IP, "sta_lookup", 0), err, lookupStation, []any{peerMAC}, nil)
			continue
		}
	}

	// Any STA previously associated with this AP but missing from the current peer list is
	// treated as disconnected. This prevents "unknown" from persisting indefinitely.
	p.markMissingSTAsOffline(apID, peerMACs)
}

func (p *Poller) markMissingSTAsOffline(apID int64, associatedMACs []string) {
	// Missing association is transient operational state. Query stable child
	// identities but do not write status back to the inventory table.
	rows, err := p.db.Query(`
		SELECT id, COALESCE(lower(mac), ''), COALESCE(host(ip_address), ''), COALESCE(site_id, 0)
		FROM devices
		WHERE parent_id = $1
		  AND role = 'sta' AND NOT managed
		  AND NOT (lower(mac) = ANY($2::text[]))
	`, apID, pq.Array(associatedMACs))
	if err != nil {
		logDBExecError(dbCtxForDevice(apID, "mark_missing_stas_offline"), err, "SELECT child devices", []any{apID, associatedMACs}, nil)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var mac, ip string
		var siteID int
		if err := rows.Scan(&id, &mac, &ip, &siteID); err != nil {
			p.logDebug("markMissingSTAsOffline: scan child of AP %d: %v", apID, err)
			continue
		}
		p.store.BindIdentityByMAC(mac, ip, int(id), siteID)
		_, changed := p.store.SetStatusByMACChanged(mac, ip, stats.StatusOffline, "not_associated", "", false)
		if changed && p.wsHub != nil {
			p.wsHub.BroadcastDeviceUpdate(int(id), ip, map[string]any{
				"id": id, "online": false, "status": "offline", "db_status": "offline", "status_reason": "not_associated",
			})
		}
	}
	if err := rows.Err(); err != nil {
		p.logDebug("markMissingSTAsOffline: iterate children of AP %d: %v", apID, err)
	}

}
