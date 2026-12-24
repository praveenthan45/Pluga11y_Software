export { createOpenAIProvider } from '../../server/openAIAltTextProvider.mjs';

/** Deterministic provider for automated tests only. Never select in production. */
export function createMockProvider() {
  return { async generate({ context }) {
    const suggestion = context?.controlKind === 'a' ? 'Go to the contact section' :
      /quarterly sales/i.test(context?.caption || '') ? 'Four blue bars rise from Q1 to Q4' :
        /image with text/i.test(context?.sectionHeading || '') ? 'Sign reading OPEN 9 AM–5 PM' :
          'Blue badge with white text';
    return { suggestion, complex: false };
  } };
}
