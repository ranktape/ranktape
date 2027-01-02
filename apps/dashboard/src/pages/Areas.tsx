import { useApp } from '../context';
import { WatchChooser } from '../components/watchAreas';

/** Settings → What we watch: the same choice as when the website was added, any time after. */
export default function Areas() {
  const { base, site, isAdmin } = useApp();
  return <WatchChooser base={base} domain={site.domain} canChange={isAdmin} saveLabel="Save" />;
}
