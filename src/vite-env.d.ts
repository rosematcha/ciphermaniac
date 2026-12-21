/** Build-time variables the app reads; vite/client supplies the rest. */
interface ImportMetaEnv {
  readonly VITE_DATA_ORIGIN?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SENTRY_RELEASE?: string;
}
