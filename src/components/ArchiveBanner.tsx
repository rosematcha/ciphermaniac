import { dateFormatter } from '../../shared/data/dateFormat';
import { tournamentDate } from '../../shared/data/tournamentKeys';
import { reportName } from '../lib/reportName';

/** On a card or archetype page the selected report lacks: which report the page shows instead. */
export function ArchiveBanner(props: { event: string }) {
  const when = () => {
    const date = tournamentDate(props.event);
    return date ? `, ${dateFormatter({ month: 'long', day: 'numeric', year: 'numeric' }).format(date)}` : '';
  };
  return (
    <div class='archive-banner' role='status'>
      Not in this report. Showing {reportName(props.event)}
      {when()}.
    </div>
  );
}
