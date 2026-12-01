// Copied from ciphermaniac-events src/pages/tournaments/PasswordForm.tsx at 4daa14fc613b4da5117d1b59a2d4638c743e79bf;
// without the password reset (the events site runs it) or the pages of its own.
import {
  type Accessor,
  createSignal,
  createUniqueId,
  type JSX,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch
} from 'solid-js';
import { PASSWORD_MIN } from '../../../shared/accounts/clerk';
import type { Problem as Refusal, Step } from '../../lib/accounts/clerk';

/** The Clerk client, loaded on first use so the dialog that only shows this form doesn't carry it. */
const clerkClient = () => import('../../lib/accounts/clerk');
type ClerkClient = Awaited<ReturnType<typeof clerkClient>>;

/** What the form asks for before Clerk has answered: sign in, or make an account. */
type Mode = 'in' | 'up';

type Draft = Record<'username' | 'email' | 'password' | 'code', string>;
/** What Clerk answered that still needs the person: a code, or an email to add. */
type Pending = Exclude<Step, { kind: 'done' }>;
type PendingOf<K extends Pending['kind']> = Extract<Pending, { kind: K }>;
type Action<T> = (clerk: ClerkClient, publishableKey: string) => Promise<T>;

/** How each part of the form reaches the flow: what was typed, the problem to show, and the way to act. */
interface Flow {
  /** What is typed in the field. */
  field: (name: keyof Draft) => string;
  setField: (name: keyof Draft, value: string) => void;
  problem: Accessor<Refusal | null>;
  busy: Accessor<boolean>;
  /** Asks Clerk, then shows the step it answers, or the problem. */
  run: (action: Action<Step>) => void;
  /** Has Clerk send a code again; true once sent. */
  resend: (send: () => Promise<void>) => Promise<boolean>;
  /** Back to the username and password, or to `mode`. */
  restart: (mode?: Mode) => void;
  /** Starts loading Clerk, when the form first takes focus. */
  warm: () => void;
  /** Whether the first field takes focus when it shows. */
  readonly focus: boolean;
}

interface TextFieldProps {
  flow: Flow;
  name: keyof Draft;
  label: string;
  type?: 'text' | 'email' | 'password';
  autocomplete: string;
  inputmode?: 'numeric' | 'email';
  minLength?: number;
  hint?: string;
  /** The first field of its part, focused as it shows. */
  first?: boolean;
}

/**
 * A labelled field over one of the draft's values, marked when Clerk refused
 * it, with the refusal under it; a refusal about the whole form marks every
 * field and shows above the buttons (Problem).
 */
function TextField(props: TextFieldProps) {
  const hintId = createUniqueId();
  const errorId = createUniqueId();
  const refused = () => props.flow.problem();
  const own = () => (refused()?.field === props.name ? refused()?.text : undefined);
  const described = () => [props.hint && hintId, own() && errorId].filter(Boolean).join(' ') || undefined;
  let input: HTMLInputElement | undefined;
  onMount(() => {
    if (props.first && props.flow.focus) {
      input?.focus();
    }
  });
  return (
    <label class='dr-field'>
      <span class='dr-label'>{props.label}</span>
      <input
        ref={input}
        class='dr-input'
        type={props.type ?? 'text'}
        name={props.name}
        autocomplete={props.autocomplete}
        inputmode={props.inputmode}
        autocapitalize='none'
        spellcheck={false}
        minLength={props.minLength}
        required
        aria-invalid={refused() && (refused()?.field ?? props.name) === props.name ? 'true' : undefined}
        aria-describedby={described()}
        value={props.flow.field(props.name)}
        onInput={event => props.flow.setField(props.name, event.currentTarget.value)}
      />
      <Show when={props.hint}>
        <span class='dr-signin-hint' id={hintId}>
          {props.hint}
        </span>
      </Show>
      <Show when={own()}>
        {text => (
          <span class='dr-error' id={errorId} role='alert'>
            {text()}
          </span>
        )}
      </Show>
    </label>
  );
}

/** A refusal about the whole form, not one field, above its buttons. */
function Problem(props: { flow: Flow }) {
  return (
    <Show when={props.flow.problem()?.field === null && props.flow.problem()}>
      {refused => (
        <p class='dr-error' role='alert'>
          {refused().text}
        </p>
      )}
    </Show>
  );
}

/** A secondary action under the submit button, set aside while Clerk is busy. */
function Swap(props: { flow: Flow; onClick: () => void; children: JSX.Element }) {
  return (
    <button type='button' class='dr-signin-swap' disabled={props.flow.busy()} onClick={() => props.onClick()}>
      {props.children}
    </button>
  );
}

/** One part of the form: its fields, the problem, then its submit button and the ways out. */
function Part(props: { flow: Flow; submit: string; onSubmit: () => void; acts?: JSX.Element; children: JSX.Element }) {
  return (
    <form
      class='dr-signin-form'
      onFocusIn={() => props.flow.warm()}
      onSubmit={event => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.children}
      <Problem flow={props.flow} />
      <div class='dr-signin-acts'>
        <button type='submit' class='btn btn-primary dr-signin-submit' disabled={props.flow.busy()}>
          {props.submit}
        </button>
        {props.acts}
      </div>
    </form>
  );
}

const trimmed = (flow: Flow, name: keyof Draft) => flow.field(name).trim();

/**
 * The username and password, signing in or making an account. Making one
 * asks for an email too. Clerk's bot check draws into #clerk-captcha, which
 * only the form making an account at that moment holds, so a page with two
 * forms has one.
 */
function Credentials(props: { flow: Flow; mode: 'in' | 'up' }) {
  const making = () => props.mode === 'up';
  function submit() {
    const username = trimmed(props.flow, 'username');
    const password = props.flow.field('password');
    if (making()) {
      const account = { username, email: trimmed(props.flow, 'email'), password };
      props.flow.run((clerk, key) => clerk.passwordSignUp(key, account));
    } else {
      props.flow.run((clerk, key) => clerk.passwordSignIn(key, username, password));
    }
  }
  return (
    <Part
      flow={props.flow}
      submit={making() ? 'Create account' : 'Sign in'}
      onSubmit={submit}
      acts={
        <Swap flow={props.flow} onClick={() => props.flow.restart(making() ? 'in' : 'up')}>
          {making() ? 'I have an account' : 'Create an account'}
        </Swap>
      }
    >
      <TextField flow={props.flow} name='username' label='Username' autocomplete='username' first />
      <Show when={making()}>
        <TextField flow={props.flow} name='email' label='Email' type='email' inputmode='email' autocomplete='email' />
      </Show>
      <TextField
        flow={props.flow}
        name='password'
        label='Password'
        type='password'
        autocomplete={making() ? 'new-password' : 'current-password'}
        minLength={making() ? PASSWORD_MIN : undefined}
        hint={making() ? `At least ${PASSWORD_MIN} characters` : undefined}
      />
      <Show when={making() && props.flow.busy()}>
        <div id='clerk-captcha' />
      </Show>
    </Part>
  );
}

/** Where a code went, and the ways to have it sent again or start over. */
function CodeActs(props: { flow: Flow; resend: () => Promise<void> }) {
  const [sent, setSent] = createSignal(false);
  function resend() {
    void props.flow.resend(props.resend).then(setSent);
  }
  return (
    <>
      <Swap flow={props.flow} onClick={resend}>
        {sent() ? 'Sent again' : 'Send again'}
      </Swap>
      <Swap flow={props.flow} onClick={() => props.flow.restart()}>
        Start over
      </Swap>
    </>
  );
}

const sentTo = (to: string) => (to ? `Sent to ${to}` : undefined);

const oneTime = () => ({ name: 'code', label: 'Code', autocomplete: 'one-time-code', inputmode: 'numeric' }) as const;

/** The code Clerk emailed, proving an email for a new account or one added at sign-in. */
function Code(props: { flow: Flow; step: PendingOf<'code'> }) {
  return (
    <Part
      flow={props.flow}
      submit='Verify'
      onSubmit={() => {
        const { verify } = props.step;
        const code = trimmed(props.flow, 'code');
        props.flow.run(() => verify(code));
      }}
      acts={<CodeActs flow={props.flow} resend={props.step.resend} />}
    >
      <TextField flow={props.flow} {...oneTime()} hint={sentTo(props.step.to)} first />
    </Part>
  );
}

/** An account made before email was asked for adds one before it is in. */
function AddEmail(props: { flow: Flow; step: PendingOf<'email'> }) {
  return (
    <Part
      flow={props.flow}
      submit='Send code'
      onSubmit={() => {
        const { add } = props.step;
        const email = trimmed(props.flow, 'email');
        props.flow.run(() => add(email));
      }}
      acts={
        <Swap flow={props.flow} onClick={() => props.flow.restart()}>
          Cancel
        </Swap>
      }
    >
      {/* Placeholder copy until it is written. */}
      <TextField
        flow={props.flow}
        name='email'
        label='Email'
        type='email'
        inputmode='email'
        autocomplete='email'
        hint='Add an email to reset your password with.'
        first
      />
    </Part>
  );
}

/** The step Clerk answered, as the part that asks for what it needs; a new step is a new part. */
function StepParts(props: { flow: Flow; step: Pending }) {
  const of = <K extends Pending['kind']>(kind: K) => (props.step.kind === kind ? (props.step as PendingOf<K>) : null);
  return (
    <Switch>
      <Match when={of('code')} keyed>
        {step => <Code flow={props.flow} step={step} />}
      </Match>
      <Match when={of('email')} keyed>
        {step => <AddEmail flow={props.flow} step={step} />}
      </Match>
    </Switch>
  );
}

/**
 * A username and password, checked by Clerk (lib/accounts/clerk.ts): sign in
 * or make an account, each through the codes Clerk emails, ending at the page
 * that asked (`next`). Clerk starts loading when the form first takes focus.
 */
export function UsernameForm(props: { publishableKey: string; next: string; focus?: boolean }) {
  const [mode, setMode] = createSignal<Mode>('in');
  const [step, setStep] = createSignal<Pending | null>(null);
  const [problem, setProblem] = createSignal<Refusal | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [moved, setMoved] = createSignal(false);
  const [draft, setDraft] = createSignal<Draft>({ username: '', email: '', password: '', code: '' });
  const setField = (name: keyof Draft, value: string) => setDraft(typed => ({ ...typed, [name]: value }));
  let warmed = false;
  function warm() {
    if (!warmed) {
      warmed = true;
      const key = props.publishableKey;
      clerkClient()
        .then(clerk => clerk.prepareClerk(key))
        .catch(() => (warmed = false));
    }
  }
  /** Runs one request to Clerk, busy meanwhile; its answer, or null once the problem shows. */
  async function attempt<T>(action: Action<T>): Promise<{ clerk: ClerkClient; answer: T } | null> {
    setBusy(true);
    setProblem(null);
    const clerk = await clerkClient().catch(() => null);
    try {
      if (!clerk) {
        throw new Error('The sign-in client did not load');
      }
      return { clerk, answer: await action(clerk, props.publishableKey) };
    } catch (error) {
      setProblem(clerk?.problemOf(error) ?? { text: 'Sign-in didn’t go through. Try again.', field: null });
      setBusy(false);
      return null;
    }
  }
  /** The token goes to the server, busy until the browser leaves; any other step shows. */
  async function run(action: Action<Step>) {
    const result = await attempt(action);
    const answer = result?.answer;
    if (answer?.kind === 'done') {
      result?.clerk.postClerkToken(answer.token, props.next);
    } else if (answer) {
      // A step asks afresh: no code from before, nor the old password as a new one.
      setDraft(typed => ({ ...typed, code: '', password: '' }));
      setMoved(true);
      setStep(answer);
      setBusy(false);
    }
  }
  async function resend(send: () => Promise<void>) {
    const sent = (await attempt(send)) !== null;
    setBusy(false);
    return sent;
  }
  function restart(next = mode()) {
    if (step()) {
      // A sign-in left waiting on an email or code is given up, not left signed in to Clerk.
      void clerkClient().then(clerk => clerk.abandonSignIn());
    }
    setMode(next);
    setStep(null);
    setProblem(null);
    setMoved(true);
  }
  // Back from the page sign-in led to, the browser may restore this one as it was left: busy.
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) {
      setBusy(false);
      setStep(null);
      setField('password', '');
    }
  };
  onMount(() => window.addEventListener('pageshow', restored));
  onCleanup(() => window.removeEventListener('pageshow', restored));
  const flow: Flow = {
    field: name => draft()[name],
    setField,
    problem,
    busy,
    run: action => void run(action),
    resend,
    restart,
    warm,
    get focus() {
      return moved() || Boolean(props.focus);
    }
  };
  return (
    <Show when={step()} keyed fallback={<Credentials flow={flow} mode={mode()} />}>
      {current => <StepParts flow={flow} step={current} />}
    </Show>
  );
}
