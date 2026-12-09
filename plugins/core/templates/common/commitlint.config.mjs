// Conventional Commits (§16). El footer `Refs: @@TICKET_KEY@@-<n>` enlaza el ticket.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'body-max-line-length': [0],
    'footer-max-line-length': [0],
  },
};
