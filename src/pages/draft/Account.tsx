/**
 * Draft's account parts: the sign-in dialog and what opens it, the line in My
 * picks that says who is signed in, and a sign-in that didn't go through.
 * Signed out, the season stays in this browser.
 * @module src/pages/draft/Account
 */

import { createSignal, ErrorBoundary, For, type JSX, lazy, Show, Suspense } from 'solid-js';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { type Me, signOut } from './data';
import { Sheet } from './Sheet';
import type { EventStore } from './store';

const UsernameForm = lazy(() => import('./PasswordForm').then(m => ({ default: m.UsernameForm })));

/** Where every sign-in comes back to, with the tab it started from (`signInTab`). */
const HERE = '/tools/draft';

/*
 * The providers' own marks, unaltered, as the events site draws its sign-in
 * buttons (ciphermaniac-events src/pages/tournaments/SignIn.tsx at
 * 4daa14fc613b4da5117d1b59a2d4638c743e79bf): Google's standard-colour G (its
 * guidelines forbid recolouring or resizing it) and Discord's symbol in white
 * on Blurple.
 */
const GoogleG = () => (
  <svg viewBox='0 0 48 48' aria-hidden='true'>
    <path
      fill='#EA4335'
      d='M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'
    />
    <path
      fill='#4285F4'
      d='M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'
    />
    <path
      fill='#FBBC05'
      d='M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'
    />
    <path
      fill='#34A853'
      d='M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'
    />
  </svg>
);

const DiscordMark = () => (
  <svg viewBox='0 0 127.14 96.36' aria-hidden='true'>
    <path
      fill='#ffffff'
      d='M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z'
    />
  </svg>
);

/** Google first, so it is at least as prominent as any other way in (its branding rules). */
const PROVIDERS: { id: string; label: string; Mark: () => JSX.Element }[] = [
  { id: 'google', label: 'Sign in with Google', Mark: GoogleG },
  { id: 'discord', label: 'Sign in with Discord', Mark: DiscordMark }
];

/** Opens the sign-in dialog, handing it the control that opened it, which takes focus back on close. */
export type OpenSignIn = (opener: HTMLElement) => void;

/** The ways in the server offers, then the username and password form behind a button of its own. */
function Ways(props: { me: Me; next: string }) {
  const [password, setPassword] = createSignal(false);
  let opener: HTMLButtonElement | undefined;
  const oauth = () => PROVIDERS.filter(p => props.me.providers.includes(p.id));
  return (
    <Show
      when={password() && props.me.clerkKey}
      fallback={
        <>
          {/* Plain links, so the router leaves them to the server. */}
          <For each={oauth()}>
            {p => (
              <a
                class={`dr-sso dr-sso-${p.id}`}
                href={`/api/auth/login/${p.id}?next=${encodeURIComponent(props.next)}`}
                rel='external'
              >
                {p.Mark()}
                <span>{p.label}</span>
              </a>
            )}
          </For>
          <Show when={props.me.clerkKey}>
            <button type='button' class='btn btn-secondary' ref={opener} onClick={() => setPassword(true)}>
              Sign in with username and password
            </button>
          </Show>
          <Show when={oauth().length === 0 && !props.me.clerkKey}>
            <p class='dr-empty'>Sign-in is not set up on this server.</p>
          </Show>
        </>
      }
    >
      {key => (
        <>
          <ErrorBoundary fallback={<p class='dr-empty'>Sign-in didn’t load. Reload the page.</p>}>
            <Suspense fallback={<Skeleton height='160px' />}>
              <UsernameForm publishableKey={key()} next={props.next} focus />
            </Suspense>
          </ErrorBoundary>
          <button
            type='button'
            class='dr-signin-swap'
            onClick={() => {
              setPassword(false);
              queueMicrotask(() => opener?.focus());
            }}
          >
            Back
          </button>
        </>
      )}
    </Show>
  );
}

/** Every way in, in a dialog: a bottom sheet on phones, as the card pick is. Signing in comes back to `tab`. */
export function SignInDialog(props: { me: Me; tab: string; opener: HTMLElement; onClose: () => void }) {
  let ways: HTMLDivElement | undefined;
  return (
    <Sheet
      label='Sign in'
      class='dr-signin'
      back={() => props.opener.focus()}
      onClose={props.onClose}
      field={() => ways?.querySelector<HTMLElement>('a, button') ?? undefined}
    >
      <h2 class='dr-signin-head'>Sign in</h2>
      <div ref={ways} class='dr-signin-ways'>
        <Ways me={props.me} next={`${HERE}?tab=${props.tab}`} />
      </div>
      <button type='button' class='btn btn-ghost dr-signin-cancel' onClick={() => props.onClose()}>
        Cancel
      </button>
    </Sheet>
  );
}

/** Why a sign-in that came back here didn't go through, in the events site's words. */
const FAILURES: Record<string, string> = {
  'signin=failed': 'Sign-in didn’t go through. Try again.',
  'signin=email': 'Add and verify an email to sign in with a password.',
  'link=used': 'That account is already linked to another user.'
};

/** The failure the address carries, read once; the address drops it so a reload doesn't show it again. */
export function signInFailure(): string {
  const url = new URL(window.location.href);
  const said = ['signin', 'link'].map(key => `${key}=${url.searchParams.get(key) ?? ''}`).find(pair => FAILURES[pair]);
  if (!said) {
    return '';
  }
  url.searchParams.delete('signin');
  url.searchParams.delete('link');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return FAILURES[said];
}

/** The tab a sign-in started from, which it comes back to; the address drops it. */
export function signInTab(): 'mine' | 'leaders' | null {
  const url = new URL(window.location.href);
  const tab = url.searchParams.get('tab');
  if (tab === null) {
    return null;
  }
  url.searchParams.delete('tab');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return tab === 'mine' || tab === 'leaders' ? tab : null;
}

/** Ends the session and starts the page over on the local season. */
async function leave() {
  await signOut();
  window.location.reload();
}

/** The end of My picks: who is signed in, or the way to the leaderboard. Nothing until the server has said. */
export function AccountLine(props: { store: EventStore; onSignIn: OpenSignIn }) {
  return (
    <Show when={props.store.me()}>
      {me => (
        <Show
          when={me().handle}
          fallback={
            <p class='dr-foot'>
              <button type='button' class='dr-link' onClick={e => props.onSignIn(e.currentTarget)}>
                Sign in
              </button>{' '}
              to sync your picks across multiple devices and appear on the leaderboard.
            </p>
          }
        >
          {handle => (
            <p class='dr-foot'>
              Signed in as {handle()}{' '}
              <button type='button' class='dr-link' onClick={() => void leave()}>
                Sign out
              </button>
            </p>
          )}
        </Show>
      )}
    </Show>
  );
}
