import { useEffect, useState } from 'react';
import { periodWords, type ClientReport, type ReportReplies } from '@ranktape/shared/src/clientReport';
import { ApiError, getJSON, send, toast } from '../api';
import { Icon } from '../components/icons';
import { SiteIcon } from '../components/logos';
import { ReportView } from '../components/ReportView';
import { Toaster } from '../components/ui';
import { bootDone } from '../motion';

/** A client's report, opened from its link: no account, no menus, nothing else of the site behind it. */
export default function OpenReport({ token }: { token: string }) {
  const [report, setReport] = useState<(ClientReport & { maker: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/report/${encodeURIComponent(token)}`;
  useEffect(() => {
    getJSON<ClientReport & { maker: boolean }>(url)
      .then((r) => {
        document.title = `${r.facts.name}, ${periodWords(r.facts)}`;
        setReport(r);
      })
      .catch((e) =>
        setError(
          e instanceof ApiError
            ? e.message
            : 'The report could not be reached. Check your connection and open the link again.',
        ),
      )
      .finally(bootDone);
  }, [url]);
  // Paper is white, whatever the screen is.
  useEffect(() => {
    const root = document.documentElement;
    let was: string | null = null;
    const paper = () => {
      was = root.getAttribute('data-theme');
      root.setAttribute('data-theme', 'light');
    };
    const screen = () => was && root.setAttribute('data-theme', was);
    window.addEventListener('beforeprint', paper);
    window.addEventListener('afterprint', screen);
    return () => {
      window.removeEventListener('beforeprint', paper);
      window.removeEventListener('afterprint', screen);
    };
  }, []);
  const answer = async (body: { step?: string; says?: string }) => {
    try {
      const got = await send<{ replies: ReportReplies }>('POST', `${url}/reply`, body);
      setReport((r) => (r ? { ...r, replies: got.replies } : r));
    } catch (e) {
      toast((e as Error).message, 'bad');
      throw e;
    }
  };
  if (error) {
    return (
      <main className="grid min-h-screen place-items-center px-6 text-center">
        <p className="max-w-[36ch] text-[20px] leading-relaxed">{error}</p>
      </main>
    );
  }
  if (!report) return null;
  const by = report.words.by;
  return (
    <main className="rep-page">
      <div className="rep-bar">
        <span className="inline-flex min-w-0 items-center gap-2.5 text-[17px] font-semibold">
          {by.site && <SiteIcon domain={by.site} size={24} />}
          <span className="truncate">{by.name || report.facts.name}</span>
        </span>
        <button
          type="button"
          onClick={() => window.print()}
          className="press rep-tool inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[16px] text-muted hover:bg-hover hover:text-ink"
        >
          <Icon name="download" size={17} /> Save as PDF
        </button>
      </div>
      <ReportView
        report={report}
        onYes={report.maker ? undefined : (step) => answer({ step }).catch(() => undefined)}
        onSays={report.maker ? undefined : (says) => answer({ says })}
      />
      {report.made !== false && (
        <div className="rep-made">
          Made with{' '}
          <a
            href="https://ranktape.com/"
            target="_blank"
            rel="noreferrer noopener"
            className="underline underline-offset-4"
          >
            RankTape
          </a>
        </div>
      )}
      <Toaster />
    </main>
  );
}
