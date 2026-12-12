jest.mock('../middlewares/auth.middleware', () => ({ buildAuthUser: jest.fn() }));
jest.mock('../config/redis', () => ({ isLocked: jest.fn() }));
jest.mock('../services/session.service', () => ({ isSessionActive: jest.fn() }));

import { playbackTicketFrom } from '../middlewares/videoPlayback.middleware';
import { videoCookieName } from '../utils/videoPlayback';

describe('video playback ticket source', () => {
  const params = { id: 'mat-1' };

  it('uses the material cookie on a same-origin deployment', () => {
    expect(playbackTicketFrom({ params, cookies: { [videoCookieName('mat-1')]: 'cookie-ticket' }, query: { t: 'query-ticket' } } as never)).toBe('cookie-ticket');
  });

  it('falls back to the t query parameter when the API is on another origin', () => {
    expect(playbackTicketFrom({ params, cookies: {}, query: { t: 'query-ticket' } } as never)).toBe('query-ticket');
  });

  it('ignores another material\'s cookie and non-string query values', () => {
    expect(playbackTicketFrom({ params, cookies: { [videoCookieName('mat-2')]: 'other' }, query: { t: ['a', 'b'] } } as never)).toBeUndefined();
  });
});
