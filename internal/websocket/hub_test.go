package websocket

import "testing"

type countEncoding struct{ calls int }

func (c *countEncoding) MarshalJSON() ([]byte, error) {
	c.calls++
	return []byte("true"), nil
}

func TestBroadcastOnlyEncodesForSubscribers(t *testing.T) {
	h := NewHub()
	data := &countEncoding{}
	h.BroadcastStatsUpdate(1, "", "", data)
	if data.calls != 0 || len(h.broadcast) != 0 {
		t.Fatal("work queued without subscribers")
	}
	h.clients[&Client{}] = true
	h.BroadcastStatsUpdate(1, "", "", data)
	if data.calls != 1 || len(h.broadcast) != 1 {
		t.Fatal("missing broadcast")
	}
}

func TestWindowOnlyGetsInvalidations(t *testing.T) {
	h := NewHub()
	window, fleet := &Client{}, &Client{}
	window.windowed.Store(true)
	h.clients[window] = true
	data := &countEncoding{}
	h.BroadcastStatsUpdate(42, "", "", "sample")
	if frame := <-h.broadcast; frame.forClient(window) == nil || frame.full != nil {
		t.Fatal("expected only a notice")
	}
	h.BroadcastStatsUpdate(42, "", "", data)
	<-h.broadcast
	if data.calls != 0 {
		t.Fatal("encoded unused AP details")
	}
	h.clients[fleet] = true
	h.BroadcastStatsUpdate(42, "", "", data)
	f := <-h.broadcast
	if data.calls != 1 || f.forClient(fleet) == nil || f.forClient(window) == nil || string(f.forClient(window)) == string(f.full) {
		t.Fatal("subscriptions crossed")
	}
	h.BroadcastJobUpdate(1, "ok", nil)
	if (<-h.broadcast).forClient(window) == nil {
		t.Fatal("missing job update")
	}
}
