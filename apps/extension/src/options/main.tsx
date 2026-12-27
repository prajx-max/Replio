import { mount } from '../ui/mount.js';
import { Options } from './Options.js';
if (location.search === '?campaigns') {
  document.title = 'Campaigns · Replio';
  void import('../campaigns/Campaigns.js').then(({ Campaigns }) =>
    mount(<Campaigns />),
  );
} else mount(<Options />);
