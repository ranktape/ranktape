/** Where their mail lives, so the code is one press away. */
export function inboxOf(email: string): { words: string; to: string } | null {
  const host = email.split('@')[1]?.toLowerCase() ?? '';
  // Half an address ("y•••@gmail.com") can't say which of their accounts: the first one opens.
  const whose = email.includes('•') ? '' : `u/${encodeURIComponent(email)}/`;
  if (/^(gmail|googlemail)\.com$/.test(host))
    return {
      words: 'Open Gmail',
      to: `https://mail.google.com/mail/${whose}#search/${encodeURIComponent('RankTape in:anywhere newer_than:1d')}`,
    };
  if (/^(outlook|hotmail|live|msn)\./.test(host))
    return { words: 'Open Outlook', to: 'https://outlook.live.com/mail/0/' };
  if (/^(yahoo|ymail)\./.test(host)) return { words: 'Open Yahoo Mail', to: 'https://mail.yahoo.com/' };
  if (/^(icloud|me|mac)\.com$/.test(host)) return { words: 'Open iCloud Mail', to: 'https://www.icloud.com/mail' };
  if (/^(proton|protonmail|pm)\./.test(host)) return { words: 'Open Proton Mail', to: 'https://mail.proton.me/' };
  return null;
}
