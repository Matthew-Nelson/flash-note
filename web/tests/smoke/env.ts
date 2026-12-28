import { E2E_PORT } from '../e2e/setup/env';

/** Shared by the Playwright config, the stand-in server and the test. */
export const STAND_IN_PORT = E2E_PORT + 1;
export const STAND_IN_URL = `http://127.0.0.1:${STAND_IN_PORT}`;
export const STAND_IN_KEY = 'smoke-stand-in';

export const GENERATED_NOTE = {
  subjective: 'Patient reports left knee pain of 5/10 after stairs.',
  objective: 'No swelling observed.',
  assessment: 'Left knee pain reported with stairs.',
  plan: 'Continue home exercise program.',
};
