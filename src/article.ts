/**
 * article.ts - "The five layers of AI memory", Eli's opinion piece, served at GET /five-layers
 * in the landing page's look (renderArticle, from the pwa kit's landing item).
 */
import { renderArticle, landingResponse as respond, type ArticleContent } from './page.js';
import { CONTENT } from './landing.js';

export const ARTICLE_PATH = '/five-layers';

const BODY = `
<p>When people talk about AI memory, they usually mean one thing: facts an assistant saves as you talk and can search later. That's useful, but it's only part of what people mean by memory. When I think about how my own memory works, or what any working system needs in order to remember, I count five layers, each with a different job. Put all five together with a model and you have something close to a whole agent.</p>
<p>I've used Pyramid with my own assistants every day for most of a year, and this is how I've come to think about it.</p>

<h2>1. Short-term: what's in front of you</h2>
<p>For an agent, short-term memory is the conversation itself: everything in the context window. It's the easiest memory to use, since the agent can connect any two things in it without looking anything up. But there isn't much room, and when the conversation ends, it's gone.</p>

<h2>2. Mid-term: where things stand</h2>
<p>Nobody remembers last month word for word. What you have is a sense of where things are and which way they've been moving: which projects you pushed forward and which you let stall, who you've been talking to, what you changed your mind about. That's mid-term memory, the last few months across everything going on in your life.</p>
<p>In Pyramid, this layer is the first level of summaries. Your assistant writes notes as you talk, and older notes get folded into short accounts of how things went.</p>

<h2>3. Long-term: the big arcs</h2>
<p>Further back, the details are gone and what's left is the shape: the job you left, the move, the project you spent a year on and then dropped, the slow change in how you think about something. That's long-term memory. In Pyramid, it's the higher levels of summaries, each one a compression of the ones below it.</p>
<p>The mid-term and long-term layers are what your assistant reads at the start of every conversation, and they stay about the same size however much you add. With them in mind from the first message, your assistant can bring up something you didn't ask about, and can tell an old plan from a current one. Last spring's plan is part of the story of how you got here, with this month's plan at the end of it.</p>

<h2>4. The notebook</h2>
<p>Then there's what you write down so you don't have to remember it. "What was the link to that site we looked at in the spring?" Nobody keeps that in their head. You look it up.</p>
<p>For an agent, the notebook is a search through the original notes, and in Pyramid your assistant can do that whenever an exact detail matters. Most AI memory systems are built around this layer, and it's a good one to have: a database with fast lookup is a great notebook. Used on its own, though, it works for a month or two, until your life has changed enough that some old notes are no longer true, and there's no way to tell them from the current ones.</p>

<h2>5. Who the agent is</h2>
<p>The last layer is who the agent is: a personality, a way of talking to you, the standing orders you've given, and the skills to follow them. Part of this is in Pyramid: your assistant keeps a self-portrait in memory, written and edited only by your assistant. You keep standing orders and skills elsewhere for now, in each assistant's own settings and files.</p>

<h2>The model and the five layers</h2>
<p>Someone once said that a chatbot is nothing but its context. I think that's close. Take the five layers and a model, and you have the whole agent. Carry the layers over and run them on the same model, and you get the same agent each time: the same history, the same sense of who you are, the same voice.</p>
<p>Pyramid is my attempt at the middle three layers, and a start on the fifth, for the assistants people already use: Claude, ChatGPT and anything else that takes an MCP connector.</p>
`;

const ARTICLE: ArticleContent = {
  name: CONTENT.name,
  icon: CONTENT.icon,
  theme: CONTENT.theme,
  title: 'The five layers of AI memory - Pyramid',
  description: 'How I think about memory for a personal AI agent: short-term, mid-term, long-term, a notebook, and who the agent is.',
  headline: 'The five layers of AI memory',
  deck: 'How I think about memory for a personal AI agent, after most of a year of living with one.',
  byline: 'Eli Finer, December 2026',
  body: BODY,
  closing: { h: 'Try Pyramid with your own assistant.', button: 'Add it to your assistant', href: '/#install' },
  topLink: CONTENT.topLink,
  footer: CONTENT.footer,
};

const ARTICLE_HTML = renderArticle(ARTICLE);

export function articleResponse(): Response {
  return respond(ARTICLE_HTML);
}
