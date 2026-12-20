package poller

import (
	"container/list"
	"context"
	"sync"
)

// pollQueue is bounded by inventory, not the number of elapsed poll intervals.
// A device has one position in either ready list or one worker. Only an
// explicit refresh can request a follow-up while that worker is busy.
type pollQueue struct {
	mu                  sync.Mutex
	ready               *sync.Cond
	scheduled, priority list.List
	pending             map[int64]*list.Element
	running             map[int64]*pollJob // nil unless a refresh arrived during the poll
	lastPriority        bool
	stopped             bool
}

func newPollQueue() *pollQueue {
	q := &pollQueue{pending: make(map[int64]*list.Element), running: make(map[int64]*pollJob)}
	q.ready = sync.NewCond(&q.mu)
	return q
}

// schedule reconciles a complete inventory scan. Keep the original order for
// waiting radios so the end of the inventory gets served even under load.
func (q *pollQueue) schedule(jobs []pollJob) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.stopped {
		return
	}
	// Remove pending work for deleted, unmanaged or backed-off devices.
	waiting := make(map[int64]*list.Element, q.scheduled.Len())
	for e := q.scheduled.Front(); e != nil; e = e.Next() {
		waiting[e.Value.(pollJob).DeviceID] = e
	}
	for _, job := range jobs {
		id := job.DeviceID
		if _, active := q.running[id]; active {
			continue
		}
		if e := waiting[id]; e != nil {
			e.Value = job
			delete(waiting, id)
		} else if q.pending[id] == nil {
			q.pending[id] = q.scheduled.PushBack(job)
		}
	}
	for id, e := range waiting {
		q.scheduled.Remove(e)
		delete(q.pending, id)
	}
	if q.scheduled.Len() > 0 {
		q.ready.Broadcast()
	}
}

func (q *pollQueue) refresh(job pollJob) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.stopped {
		return context.Canceled
	}
	id := job.DeviceID
	if _, active := q.running[id]; active {
		q.running[id] = &job
		return nil
	}
	if e := q.pending[id]; e != nil {
		// Remove is a no-op for an element belonging to the other list.
		q.scheduled.Remove(e)
		q.priority.Remove(e)
	}
	q.pending[id] = q.priority.PushBack(job)
	q.ready.Signal()
	return nil
}

func (q *pollQueue) next() (pollJob, bool, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for !q.stopped && len(q.pending) == 0 {
		q.ready.Wait()
	}
	if q.stopped {
		return pollJob{}, false, false
	}
	// Alternate when both lists have work, including during bulk refreshes.
	priority := q.priority.Len() > 0 && (!q.lastPriority || q.scheduled.Len() == 0)
	queue := &q.scheduled
	if priority {
		queue = &q.priority
	}
	q.lastPriority = priority
	job := queue.Remove(queue.Front()).(pollJob)
	delete(q.pending, job.DeviceID)
	q.running[job.DeviceID] = nil
	return job, priority, true
}

func (q *pollQueue) done(id int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := q.running[id]
	delete(q.running, id)
	if job != nil && !q.stopped {
		q.pending[id] = q.priority.PushBack(*job)
		q.ready.Signal()
	}
}

func (q *pollQueue) counts() (waiting, running int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	waiting = len(q.pending)
	for _, followUp := range q.running {
		if followUp != nil {
			waiting++
		}
	}
	return waiting, len(q.running)
}

func (q *pollQueue) stop() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.stopped = true
	q.scheduled.Init()
	q.priority.Init()
	clear(q.pending)
	q.ready.Broadcast()
}
