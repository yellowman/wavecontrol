package stats

import "time"

// A host may belong to more than one list. Its row ID identifies a distinct
// polling schedule, even if another entry has the same address.
type drilldownPoll struct {
	listID  int
	running bool
	at      time.Time
	message string
}

// BeginDrilldownPoll returns a completion function, or nil while the previous
// poll is in progress. Readers keep seeing the last completed result.
func (s *Store) BeginDrilldownPoll(listID, hostID int) func(error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	poll := s.drilldown[hostID]
	if poll == nil {
		poll = &drilldownPoll{listID: listID}
		s.drilldown[hostID] = poll
	}
	if poll.running {
		return nil
	}
	poll.running = true
	return func(err error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		// A late completion can only update its original entry. It cannot
		// put a deleted host or list back into the store.
		poll.at = time.Now()
		poll.running = false
		poll.message = ""
		if err != nil {
			poll.message = err.Error()
		}
	}
}

func (s *Store) DrilldownStatus(hostID int) (time.Time, string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if poll := s.drilldown[hostID]; poll != nil {
		return poll.at, poll.message
	}
	return time.Time{}, ""
}

func (s *Store) ForgetDrilldownHost(hostID int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.drilldown, hostID)
}

func (s *Store) ForgetDrilldownList(listID int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, poll := range s.drilldown {
		if poll.listID == listID {
			delete(s.drilldown, id)
		}
	}
}
