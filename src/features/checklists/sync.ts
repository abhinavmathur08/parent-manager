// Registers the checklists table with the household sync layer at module load (K-02.1).
// Imported by the tab layout, so the table exists before the local copy opens.
import { defineSyncTable } from '@/lib/sync';

import { CHECKLISTS } from './tables';

defineSyncTable(CHECKLISTS);
