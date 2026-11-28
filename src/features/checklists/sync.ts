// Registers the checklists tables with the household sync layer at module load (K-02.1).
// Imported by the tab layout, so the tables exist before the local copy opens.
import { defineSyncTable } from '@/lib/sync';

import { CHECKLIST_DISMISSALS, CHECKLISTS } from './tables';

defineSyncTable(CHECKLISTS);
defineSyncTable(CHECKLIST_DISMISSALS);
