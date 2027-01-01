export const GoogleNote = ({ className = '' }: { className?: string }) => (
  <p className={`text-[15px] text-muted ${className}`}>
    What Google tells you stays in your workspace.{' '}
    <a
      href="/privacy#google"
      target="_blank"
      rel="noopener"
      className="whitespace-nowrap font-medium underline-offset-4 hover:text-ink hover:underline"
    >
      How we keep it
    </a>
  </p>
);
