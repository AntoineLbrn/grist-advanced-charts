// Permanent source-row filters are exercised through the Grist provider's initial, refresh,
// reload and live-update paths, not just as an isolated predicate.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, resolve as _resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = _resolve(dirname(fileURLToPath(import.meta.url)), '..');
const R = (p) => pathToFileURL(_resolve(ROOT, p)).href;
let pass = 0, fail = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else { fail++; console.log(`  FAIL ${name}\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`); }
};
const same = (name, got, want) => {
  if (got === want) pass++;
  else { fail++; console.log(`  FAIL ${name}`); }
};

const doc = {
  PUBLICATION2: {
    cols: [{ id: 'Financement_SPHINX_', type: 'Bool' }, { id: 'Title', type: 'Text' }],
    rows: [
      { id: 1, 'Financement_SPHINX_': true, Title: 'Included' },
      { id: 2, 'Financement_SPHINX_': false, Title: 'False' },
      { id: 3, 'Financement_SPHINX_': null, Title: 'Null' },
      { id: 4, Title: 'Missing' },
      { id: 5, 'Financement_SPHINX_': 'true', Title: 'Unexpected type' },
    ],
  },
  Other: {
    cols: [{ id: 'Value', type: 'Text' }, { id: 'Active', type: 'Bool' }],
    rows: [{ id: 10, Value: 'unchanged', Active: true }, { id: 11, Value: 'also unchanged', Active: false }],
  },
};

function meta() {
  const T = { id: [], tableId: [] };
  const C = { id: [], parentId: [], colId: [], label: [], type: [], visibleCol: [], isFormula: [], formula: [], widgetOptions: [] };
  let colId = 0;
  Object.keys(doc).forEach((table, tableIndex) => {
    T.id.push(tableIndex + 1);
    T.tableId.push(table);
    for (const col of doc[table].cols) {
      colId++;
      C.id.push(colId);
      C.parentId.push(tableIndex + 1);
      C.colId.push(col.id);
      C.label.push(col.id);
      C.type.push(col.type);
      C.visibleCol.push(0);
      C.isFormula.push(false);
      C.formula.push('');
      C.widgetOptions.push('');
    }
  });
  return { T, C };
}

const docApi = {
  listTables: async () => Object.keys(doc),
  fetchTable: async (name) => {
    if (name === '_grist_Tables') return meta().T;
    if (name === '_grist_Tables_column') return meta().C;
    const table = doc[name];
    if (!table) throw new Error(`Unknown table: ${name}`);
    const out = { id: table.rows.map((row) => row.id) };
    for (const col of table.cols) out[col.id] = table.rows.map((row) => row[col.id]);
    return out;
  },
};
const listeners = [];
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.top = {};
globalThis.location = { search: '' };
globalThis.grist = {
  ready: () => setTimeout(() => listeners.forEach((fn) => fn({ settings: { accessLevel: 'full' } })), 5),
  on: (evt, fn) => { if (evt === 'message') listeners.push(fn); },
  docApi,
};

const bridge = await import(R('src/grist/bridge.js'));
const { GristProvider, filterRecords } = await import(R('src/data/provider.js'));
eq('connects to the fake Grist document', await bridge.connect(500), true);

const sample = [
  { id: 1, 'Financement_SPHINX_': true },
  { id: 2, 'Financement_SPHINX_': false },
  { id: 3, 'Financement_SPHINX_': null },
  { id: 4 },
  { id: 5, 'Financement_SPHINX_': 'true' },
];
const sampleBefore = JSON.stringify(sample);
const filteredSample = filterRecords('PUBLICATION2', sample);
eq('strictly retains only Boolean true', filteredSample.map((row) => row.id), [1]);
eq('missing configured column excludes the row', filterRecords('PUBLICATION2', [{ id: 9 }]), []);
eq('custom table, column, and false condition are supported',
  filterRecords('Other', [{ id: 10, Active: true }, { id: 11, Active: false }], [
    { tableId: 'Other', columnId: 'Active', keepValue: false },
  ]).map((row) => row.id), [11]);
eq('filtering leaves input rows and order untouched', JSON.stringify(sample), sampleBefore);
same('filtered rows retain original record objects', filteredSample[0], sample[0]);
const otherRows = [{ id: 1, Value: 'unchanged' }];
same('other tables return their original array unchanged', filterRecords('Other', otherRows), otherRows);

const beforePrime = JSON.stringify(doc);
const provider = await new GristProvider().init();
await provider.prime(['PUBLICATION2', 'Other']);
eq('initial load feeds only retained records to consumers', provider.records('PUBLICATION2').map((row) => row.id), [1]);
eq('non-target table records remain intact', provider.records('Other').map((row) => row.id), [10, 11]);
eq('initial load does not mutate Grist source data', JSON.stringify(doc), beforePrime);

provider.setRowFilters([{ tableId: 'Other', columnId: 'Active', keepValue: false }]);
eq('provider accepts filters configured for another table', provider.records('Other').map((row) => row.id), [11]);
await provider.reload(['PUBLICATION2', 'Other']);
eq('custom row-filter settings remain active after reload', provider.records('Other').map((row) => row.id), [11]);
provider.setRowFilters([]);
eq('an explicitly empty configuration disables defaults', provider.records('PUBLICATION2').map((row) => row.id), [1, 2, 3, 4, 5]);
provider.setRowFilters(undefined);
eq('missing configuration preserves the legacy default filter', provider.records('PUBLICATION2').map((row) => row.id), [1]);

doc.PUBLICATION2.rows[1]['Financement_SPHINX_'] = true;
const beforeRefresh = JSON.stringify(doc);
const refreshed = await provider.refresh('PUBLICATION2');
eq('explicit refresh returns filtered records', refreshed.map((row) => row.id), [1, 2]);
eq('explicit refresh updates the shared provider view', provider.records('PUBLICATION2').map((row) => row.id), [1, 2]);
eq('explicit refresh does not mutate Grist source data', JSON.stringify(doc), beforeRefresh);

doc.PUBLICATION2.rows[1]['Financement_SPHINX_'] = false;
doc.PUBLICATION2.rows.push({ id: 6, 'Financement_SPHINX_': true, Title: 'New' });
const beforeLiveRefresh = JSON.stringify(doc);
eq('live refresh detects source changes', await provider.refreshCached(), true);
eq('live refresh exposes only qualifying records', provider.records('PUBLICATION2').map((row) => row.id), [1, 6]);
eq('live refresh does not mutate Grist source data', JSON.stringify(doc), beforeLiveRefresh);

doc.PUBLICATION2.rows[0]['Financement_SPHINX_'] = false;
doc.PUBLICATION2.rows[2]['Financement_SPHINX_'] = true;
const beforeReload = JSON.stringify(doc);
await provider.reload(['PUBLICATION2', 'Other']);
eq('full reload reapplies the configured filter', provider.records('PUBLICATION2').map((row) => row.id), [3, 6]);
eq('full reload leaves other tables unchanged', provider.records('Other').map((row) => row.id), [10, 11]);
eq('full reload does not mutate Grist source data', JSON.stringify(doc), beforeReload);

const builderSource = readFileSync(_resolve(ROOT, 'src/builder/index.js'), 'utf8');
eq('row filters are available from the site Settings menu', builderSource.includes("title: 'Row filters'"), true);
eq('the panel offers table and yes/no column selectors', builderSource.includes('tablePicker(provider') && builderSource.includes('function openRowFiltersPanel()'), true);

console.log(`row-filter: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
