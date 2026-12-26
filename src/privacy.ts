/**
 * privacy.ts - the privacy policy, served at GET /privacy in the landing page's look. It
 * describes what this code does, so when what gets stored or who can see it changes, change
 * this page too.
 */
import { renderArticle, landingResponse as respond, type ArticleContent } from './page.js';
import { CONTENT } from './landing.js';

export const PRIVACY_PATH = '/privacy';

const REPO = 'https://github.com/finereli/pyramid-mcp';

const BODY = `
<p>Short version: Pyramid stores what your AI agents write down about you, encrypted, and shows it only to the agents you connect. It keeps your email address so I can reach you. Nothing is sold, shared or used for advertising.</p>

<h2>Who runs this</h2>
<p>The hosted copy at pyramid.finereli.com is run by me, <a href="https://x.com/finereli" rel="noopener">Eli Finer</a>. The software is <a href="${REPO}">open source</a>, and you can run your own copy on your own Cloudflare account instead, in which case none of this applies to you.</p>

<h2>Your account</h2>
<p>You sign in with Google through login.finereli.com. Pyramid keeps your Google account id, which tells your memory apart from everyone else's, and the email address you signed in with, stored apart from your memory. I use the email to write to you about outages, changes to the service or this policy, problems with your account, and other things I make that you may find useful, or to ask how you use Pyramid. I won't sell it or share it.</p>

<h2>What it keeps</h2>
<p>The notes your agents write as you talk, the summaries made from them, the names and descriptions of the topics they're filed under, each agent's self-portrait, the skill pages your agents write, and the embeddings used to search them. Each person's memory is a separate database at Cloudflare.</p>
<p>To write the summaries, Pyramid sends the text of your notes to Claude Haiku, Anthropic's model, through OpenRouter, with OpenRouter's setting that rules out providers who keep or train on the data. To make the search, it sends the same text to a model that Cloudflare runs (Workers AI), the same company that hosts the service. Neither Anthropic nor Cloudflare uses that text to train models.</p>

<h2>Encryption</h2>
<p>All of that is encrypted with AES-256-GCM before it's stored, under a key of its own. That key is stored only locked by your personal key, which comes from the login service when you sign in and is never stored. Dates, counts and the links between notes and topics stay readable, so someone with access to the database could see how much you use Pyramid and when, but not what any note says.</p>
<p>This is encryption at rest, not end-to-end. The login service is run by me and can work out your key, and while your agent is making a request, the server holds the key in memory and works with your notes in plain text. Your memory's key is also locked to an offline recovery key that I keep on paper, so a lost secret doesn't mean a lost memory. What the encryption protects against is a leaked database, a stolen backup, or someone at the hosting company looking. I don't read your memory, but since I could work out your key, that's a promise and not a lock. It's why the code is open source and why you can run your own copy.</p>

<h2>Who can see it</h2>
<p>You, and the AI agents you connect. When an agent reads your memory, the text it reads goes to whoever runs that agent, for example the company behind the model, under your own agreement with them.</p>
<p>Pyramid doesn't sell data, use it for advertising, use it to train models, or share it with anyone else.</p>

<h2>Visits to these pages</h2>
<p>Pyramid counts visits to its public pages per day, along with the site a visitor came from. It doesn't record who visited, and it doesn't use tracking cookies or an analytics service.</p>

<h2>Taking it with you, and deleting it</h2>
<p>Ask your agent for an export and you'll get a one-use link, good for 15 minutes, to a full copy of your memory as a plain SQL file. It opens with sqlite3 and loads into any Pyramid server, including your own.</p>
<p>To delete your memory and your account, open an <a href="${REPO}/issues">issue on GitHub</a> or message <a href="https://x.com/finereli" rel="noopener">@finereli</a> on X, and I'll erase your memory, your email address and your account.</p>

<h2>Questions and changes</h2>
<p>Questions go to the same places. If this policy changes, the new version replaces this page and the date at the top changes with it.</p>
`;

const PRIVACY: ArticleContent = {
  name: CONTENT.name,
  icon: CONTENT.icon,
  theme: CONTENT.theme,
  title: 'Privacy policy - Pyramid',
  description: 'What Pyramid stores, how it is encrypted, and who can see it.',
  headline: 'Privacy policy',
  byline: 'Last updated December 11, 2026',
  body: BODY,
  topLink: CONTENT.topLink,
  footer: CONTENT.footer,
};

const PRIVACY_HTML = renderArticle(PRIVACY);

export function privacyResponse(): Response {
  return respond(PRIVACY_HTML);
}
