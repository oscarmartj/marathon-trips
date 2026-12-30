/** Task 24.6: the wording of the monitor's email to the owners, per locale. Staff only; en-AU is the fallback. */
export const MONITOR_ALERT_MESSAGES: Record<string, { subject: string; intro: string; open: string; guide: string; off: string }> = {
  'en-AU': {
    subject: '{brand}: the system needs attention',
    intro: 'The system monitor reports these problems:',
    open: 'Sign in to the staff panel, then open the monitor:',
    guide: 'What each code means and what to do is in the deployment guide.',
    off: 'This email is sent at most once a day. The setting "{setting}" turns it off.',
  },
};
