package airmax

import (
	"errors"
	"net/http"
	"net/url"
)

var errSessionExpired = errors.New("AirOS session expired")

// StatusSession belongs to one poller target. Retain the cookie jar, never
// the client (which also holds credentials and a transport).
type StatusSession struct {
	jar    http.CookieJar
	scheme string
}

func (s *StatusSession) Active() bool { return s.jar != nil }

// Read retries once after a login redirect or explicit session rejection.
// loginFailed distinguishes a login failure from a status read failure.
func (s *StatusSession) Read(c *Client, login func() error) (status *Status, loginFailed bool, err error) {
	if s.jar != nil {
		target := &url.URL{Scheme: s.scheme, Host: c.host, Path: "/status.cgi"}
		if len(s.jar.Cookies(target)) > 0 {
			fresh := c.httpClient.Jar
			c.httpClient.Jar, c.scheme = s.jar, s.scheme
			status, err = c.GetStatus()
			if !errors.Is(err, errSessionExpired) {
				return status, false, err
			}
			c.httpClient.Jar = fresh
		}
		*s = StatusSession{}
	}
	if err = login(); err != nil {
		return nil, true, err
	}
	status, err = c.GetStatus()
	if err == nil {
		s.jar, s.scheme = c.httpClient.Jar, c.scheme
	}
	return status, false, err
}
