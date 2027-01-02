import type { Finding } from './components/FirstLook';

/**
 * What the first look found, in a few words and a number. The whole sentence (packages/engine/src/notes.ts,
 * grow/first.ts) opens under it, so nothing is lost. A sentence this doesn't know is said whole: short is
 * never worth being wrong.
 */
export interface Short {
  name: string;
  /** what stands at the end of the line */
  value?: string;
  note?: string;
}

export function firstSay(n: Pick<Finding, 'id' | 'tone' | 'says' | 'seen'>): Short {
  const m = (re: RegExp) => re.exec(n.says);
  const own = n.seen?.[0];
  let x: RegExpExecArray | null;
  switch (n.id) {
    case 'place':
      if ((x = m(/^You are (#[\d,]+) of /))) return { name: 'Your place on the web', value: x[1]! };
      if (m(/^Nobody links to you yet\./)) return { name: 'Nobody links to you yet' };
      break;
    case 'home':
      if ((x = m(/^Your home page opened in (.+?)\. Your headline:$/)))
        return { name: 'Your page opens', value: x[1]!.replace(/ seconds?$/, ' s'), note: own };
      if (m(/^Your home page opened in .+, but it arrived empty\./))
        return { name: 'Your page arrives empty', note: own };
      if (m(/^Your home page has no main heading\./)) return { name: 'No main heading', note: own };
      if (m(/^Your home page has no heading and no title\.$/)) return { name: 'No heading and no title' };
      if (m(/^Your home page tells Google not to list it\.$/)) return { name: 'Your page hides from Google' };
      if (m(/^This is your free address\./)) return { name: 'Your real address is another one', note: own };
      if (m(/^A security check answered instead of your site/)) return { name: 'A security check kept us out' };
      if ((x = m(/^Your home page answers with an error \((\d+)\)\.$/)))
        return { name: 'Your page shows an error', value: x[1]! };
      if (m(/^Your home page did not open for us\.$/)) return { name: 'Your page did not open' };
      break;
    case 'words':
      if ((x = m(/^AI readers get ([\d,]+) words from your home page\.$/)))
        return { name: 'AI can read you', value: `${x[1]} words` };
      if ((x = m(/^Without JavaScript your home page has ([\d,]+) words?\./)))
        return { name: 'AI can hardly read you', value: `${x[1]} ${x[1] === '1' ? 'word' : 'words'}` };
      if ((x = m(/keeps a copy of ([\d,]+) words for AI readers\.$/)))
        return { name: 'AI reads a copy of your page', value: `${x[1]} words` };
      if (m(/^Base44 says it hands AI crawlers a finished copy/)) return { name: 'Only AI crawlers get your page' };
      break;
    case 'pages':
      if ((x = m(/^([\d,]+) links? on your site leads? nowhere\.$/)))
        return { name: x[1] === '1' ? 'A link that leads nowhere' : 'Links that lead nowhere', value: x[1]! };
      if ((x = m(/^Your sitemap lists ([\d,]+) pages?\. We read [\d,]+ and found no dead links\.$/)))
        return { name: 'No dead links', value: `${x[1]} ${x[1] === '1' ? 'page' : 'pages'}` };
      if (m(/There is no sitemap, so Google has no list of them\.$/))
        return { name: 'Google has no list of your pages' };
      if (m(/Your sitemap is empty, so Google has no list of them\.$/)) return { name: 'Your sitemap is empty' };
      break;
    case 'doors':
      if ((x = m(/^(\d+) of (\d+) search and AI readers are kept out\.$/)))
        return { name: 'Kept out: search and AI readers', value: `${x[1]} of ${x[2]}` };
      if ((x = m(/^(\d+) of (\d+) search and AI readers get a nearly empty page\.$/)))
        return { name: 'AI readers get an empty page', value: `${x[1]} of ${x[2]}` };
      if ((x = m(/^(\d+) of (\d+) search and AI readers got in\./)))
        return { name: 'Search and AI readers got in', value: `${x[1]} of ${x[2]}` };
      if (n.tone === 'good') return { name: 'Open to' };
      break;
    case 'name':
      if (m(/^Search boxes know the name /)) return { name: 'Your name is known' };
      if ((x = m(/^Type “.+” and search boxes offer “(.+)” instead\.$/)))
        return { name: 'Your name becomes', value: x[1]! };
      if (m(/^Search boxes don't know “.+” yet\./)) return { name: 'Your name is new' };
      break;
    case 'kind':
      if ((x = m(/^You (?:come across as|told us you are) (.+)\.$/))) return { name: `You are ${x[1]}` };
      if (m(/^We couldn't tell from your title and headline what you offer\./)) return { name: 'What do you offer?' };
      break;
    case 'searches':
      if ((x = m(/^You have a page for all (\d+) real searches? we found that fit you\.$/)))
        return { name: 'Searches you answer', value: `${x[1]} of ${x[1]}` };
      if ((x = m(/^(\d+) real search(?:es)? fits? you\. You have a page for (\d+)\. Still missing:$/)))
        return { name: 'Searches you answer', value: `${x[2]} of ${x[1]}` };
      if ((x = m(/^(\d+) real search(?:es)? fits? you, and no page of yours answers (?:one|it) yet:$/)))
        return { name: 'Searches you answer', value: `0 of ${x[1]}` };
      break;
    case 'rivals':
      if ((x = m(/^(?:Your own pages compare you with|Next to you in search results:) (.+)\.$/)))
        return { name: 'Beside you', value: x[1]! };
      break;
  }
  return { name: n.says, ...(own ? { note: own } : {}) };
}
