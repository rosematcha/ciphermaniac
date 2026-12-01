// Copied from ciphermaniac-events src/pages/tournaments/WelcomePage.tsx at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; the
// age check alone, since this site lands an older account where its sign-in started instead of offering it a username.
/**
 * /welcome: the age check a new sign-up waits on before it has an account
 * (functions/api/auth/age.ts), with the username and name it may start with.
 * The birth date goes to the server, which keeps the year alone and only for
 * someone 16 or older; anyone younger is told so and nothing about them is
 * kept. Nothing but the birth date is required. Once through, the page goes
 * where sign-in started.
 */

import { createResource, createSignal, type JSX, Match, onMount, Show, Switch } from 'solid-js';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { isRecord } from '../../shared/data/validate';
import '../styles/pages/welcome.css';

type Stage = 'asking' | 'sending' | 'refused' | 'expired';

interface Setup {
  handle: string;
  firstName: string;
  lastName: string;
}

const UNREACHABLE = 'Couldn’t reach the site. Check your connection.';

/** The age check's answer: its status, and the server's words when it refused. */
async function ask(init?: RequestInit): Promise<{ status: number; error: string; next: string }> {
  try {
    const response = await fetch('/api/auth/age', { ...init, headers: { 'Content-Type': 'application/json' } });
    const body: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    const read = (key: string) => (isRecord(body) && typeof body[key] === 'string' ? body[key] : '');
    return { status: response.status, error: read('error'), next: read('next') };
  } catch {
    return { status: 0, error: UNREACHABLE, next: '' };
  }
}

function stageFor(status: number): Stage {
  return status === 403 ? 'refused' : status === 410 ? 'expired' : 'asking';
}

function Field(props: { id: string; label: string; children: JSX.Element }) {
  return (
    <div class='wl-field'>
      <label class='wl-label' for={props.id}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}

/** The username and name fields, each optional. */
function SetupFields(props: { setup: Setup; onSetup: (setup: Setup) => void }) {
  const set = (key: keyof Setup) => (event: InputEvent & { currentTarget: HTMLInputElement }) =>
    props.onSetup({ ...props.setup, [key]: event.currentTarget.value });
  return (
    <>
      <Field id='welcome-handle' label='Username'>
        <input
          id='welcome-handle'
          class='wl-input wl-handle'
          autocomplete='username'
          autocapitalize='none'
          spellcheck={false}
          value={props.setup.handle}
          onInput={set('handle')}
        />
      </Field>
      <Field id='welcome-first' label='First name'>
        <input
          id='welcome-first'
          class='wl-input wl-name'
          autocomplete='given-name'
          autocapitalize='words'
          value={props.setup.firstName}
          onInput={set('firstName')}
        />
      </Field>
      <Field id='welcome-last' label='Last name'>
        <input
          id='welcome-last'
          class='wl-input wl-name'
          autocomplete='family-name'
          autocapitalize='words'
          value={props.setup.lastName}
          onInput={set('lastName')}
        />
      </Field>
    </>
  );
}

/** The age check's answer when it ends the form: too young, or the wait ran out. */
function Answer(props: { stage: Stage; error: string | null }) {
  return (
    <>
      <div class='wl-bar'>
        {/* The form, and the button focus was on, are gone: the answer takes focus and is read out. */}
        <p ref={el => queueMicrotask(() => el.focus())} class='wl-answer' role='alert' tabIndex={-1}>
          {props.error}
        </p>
      </div>
      <div class='wl-bar'>
        <Show
          when={props.stage === 'expired'}
          fallback={
            <>
              {/* Too young for an account, not for events: the ways on are the 404 page's. */}
              <a class='btn btn-secondary' href='/tools/event-locator'>
                Find an event
              </a>
              <a class='btn btn-ghost' href='/'>
                Go home
              </a>
            </>
          }
        >
          {/* Draft is where this site signs in. */}
          <a class='btn btn-secondary' href='/tools/draft'>
            Sign in
          </a>
        </Show>
      </div>
    </>
  );
}

export function WelcomePage() {
  const [setup, setSetup] = createSignal<Setup>({ handle: '', firstName: '', lastName: '' });
  const [birthDate, setBirthDate] = createSignal('');
  const [stage, setStage] = createSignal<Stage>('asking');
  const [error, setError] = createSignal<string | null>(null);
  const fail = (status: number, text: string) => {
    setStage(stageFor(status));
    setError(text);
  };
  onMount(() => {
    document.title = 'Set up your account — Ciphermaniac';
  });
  // Without a sign-up waiting, the form could only end at sign-in: that is asked for first.
  const [waiting] = createResource(() =>
    ask().then(answer => {
      if (answer.status === 410) {
        fail(answer.status, answer.error);
      }
      return true;
    })
  );

  async function send(event: SubmitEvent) {
    event.preventDefault();
    setStage('sending');
    setError(null);
    const answer = await ask({ method: 'POST', body: JSON.stringify({ ...setup(), birthDate: birthDate() }) });
    if (answer.status === 200) {
      // A full load, so every part of the page reads the new session.
      window.location.assign(answer.next);
    } else {
      fail(answer.status, answer.error || UNREACHABLE);
    }
  }

  return (
    <div class='wl-page'>
      <h1 class='wl-hero'>Set up your account</h1>
      <section class='wl-box'>
        <Switch fallback={<Skeleton height='240px' />}>
          <Match when={stage() === 'refused' || stage() === 'expired'}>
            <Answer stage={stage()} error={error()} />
          </Match>
          <Match when={waiting()}>
            <form class='wl-bar wl-form' onSubmit={event => void send(event)}>
              <SetupFields setup={setup()} onSetup={setSetup} />
              <Field id='welcome-birth' label='Birth date'>
                <input
                  id='welcome-birth'
                  class='wl-input wl-date'
                  type='date'
                  required
                  autocomplete='bday'
                  value={birthDate()}
                  onInput={event => setBirthDate(event.currentTarget.value)}
                />
              </Field>
              <div class='wl-actions'>
                <button type='submit' class='btn btn-primary' disabled={stage() === 'sending'}>
                  Continue
                </button>
              </div>
              <Show when={error()}>
                <p class='wl-error' role='alert'>
                  {error()}
                </p>
              </Show>
            </form>
          </Match>
        </Switch>
      </section>
      <p class='wl-legal'>
        <a href='/terms'>Terms of service</a>
        <a href='/privacy'>Privacy policy</a>
      </p>
    </div>
  );
}
