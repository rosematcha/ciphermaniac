import { appConfig } from '../../vite.config.ts';
import { fixtureRelease } from './release-fixture.ts';

// `vite preview` inherits the dev server's proxy, which would load card art from production.
export default { ...appConfig(fixtureRelease), preview: { proxy: {} } };
