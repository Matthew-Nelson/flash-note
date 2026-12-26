import { config } from '@/server/db/config';
import { SignupForm } from './SignupForm';

export default function SignupPage() {
  return (
    <SignupForm
      pilotMode={config.PILOT_MODE}
      subtitle={
        config.PILOT_MODE
          ? 'Use your invited email address and code for 7 days of pilot access'
          : 'Start your 14-day free trial'
      }
    />
  );
}
