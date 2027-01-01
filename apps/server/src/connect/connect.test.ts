import { describe, expect, test } from 'bun:test';
import type { Integration } from '../revenue/integrations';
import { platformById, stateOf } from './connect';

const gsc = platformById('gsc')!;
const ga4 = platformById('ga4')!;
const row = (config: Record<string, unknown>, more: Partial<Integration> = {}): Integration =>
  ({
    id: 'i',
    site_id: 's',
    provider: 'gsc',
    config,
    status: 'ok',
    has_secret: true,
    created_at: 0,
    updated_at: 0,
    last_event_at: null,
    last_error: null,
    last_error_at: null,
    events_received: 0,
    test_events: 0,
    ...more,
  }) as Integration;

describe('what each Connect tile shows', () => {
  test('Search Console added by Get found (our own Google sign-in) shows as connected, not as a Connect button that starts over', () => {
    expect(stateOf(gsc, row({ via: 'oauth', property: 'sc-domain:a.example', initialSyncDone: false }), true)).toBe(
      'reading',
    );
    expect(stateOf(gsc, row({ via: 'oauth', property: 'sc-domain:a.example', initialSyncDone: true }), true)).toBe(
      'live',
    );
    expect(
      stateOf(
        gsc,
        row({ via: 'service', property: 'https://a.example/', initialSyncDone: true }, { status: 'error' }),
        true,
      ),
    ).toBe('error');
  });

  test('signed in but nothing proven yet, or no login kept: still a Connect button', () => {
    expect(stateOf(gsc, row({ via: 'oauth', property: null }), true)).toBe('ready');
    expect(stateOf(gsc, row({ via: 'oauth', property: 'sc-domain:a.example' }, { has_secret: false }), true)).toBe(
      'ready',
    );
    expect(stateOf(ga4, row({ property: 'properties/1' }), true)).toBe('ready');
    expect(stateOf(gsc, undefined, true)).toBe('ready');
  });

  test('our own Google sign-in needs no Composio: connected is connected', () => {
    expect(stateOf(gsc, row({ via: 'oauth', property: 'sc-domain:a.example', initialSyncDone: true }), false)).toBe(
      'live',
    );
    expect(stateOf(gsc, row({ via: 'service', property: 'sc-domain:a.example', initialSyncDone: false }), false)).toBe(
      'reading',
    );
    expect(
      stateOf(
        gsc,
        row({ via: 'oauth', property: 'sc-domain:a.example', initialSyncDone: true }, { status: 'error' }),
        false,
      ),
    ).toBe('error');
  });

  test('Composio connections are as before, and nothing else shows while Composio is off', () => {
    expect(stateOf(gsc, row({ via: 'composio', property: null }), true)).toBe('choose');
    expect(stateOf(gsc, row({ via: 'composio', property: 'sc-domain:a.example', initialSyncDone: true }), true)).toBe(
      'live',
    );
    expect(stateOf(gsc, row({ via: 'composio', property: 'sc-domain:a.example', initialSyncDone: true }), false)).toBe(
      'off',
    );
    expect(stateOf(gsc, row({ via: 'oauth', property: null }), false)).toBe('off');
    expect(stateOf(gsc, undefined, false)).toBe('off');
    expect(stateOf(ga4, row({ via: 'oauth', property: 'properties/1' }), false)).toBe('off');
  });
});
