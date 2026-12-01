/**
 * Public site switch. Matches REFERRALS_ENABLED on the API, but the static pages
 * can only see a build-time value. Leave it unset until go-live.
 * Set VITE_REFERRALS_ENABLED=true for the production build when the program opens.
 */
export const REFERRALS_PUBLIC = import.meta.env.VITE_REFERRALS_ENABLED === 'true';
