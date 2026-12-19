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
