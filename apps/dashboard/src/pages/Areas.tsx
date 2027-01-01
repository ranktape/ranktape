import { useApp } from '../context';
import { WatchChooser } from '../components/watchAreas';

export default function Areas() {
  const { base, site, isAdmin } = useApp();
  return <WatchChooser base={base} domain={site.domain} canChange={isAdmin} saveLabel="Save" />;
}
