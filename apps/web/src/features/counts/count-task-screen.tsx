import { ArrowRight, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { CountedQtySchema, Permission, TASK_STATUS_LABELS, type Task } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { workErrorMessage } from '../../lib/network';
import { useAuth } from '../auth/use-auth';
import { newKey } from '../inbound/api';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useTaskCommand } from '../tasks/api';
import { useTaskDraft } from '../tasks/task-draft';
import { BackToTasks, SourceRef, WaitingForConnection } from '../tasks/task-screen-parts';
import { useGoToNextTask } from '../tasks/use-go-to-next-task';

interface FoundLine {
  item: PickedRecord;
  qty: number;
}

/** What survives a reload: the bin, the list counted so far and the Idempotency-Key. */
interface CountDraft {
  key: string;
  bin: PickedRecord | null;
  found: FoundLine[];
}

/**
 * One BLIND count of one bin, laid out for a phone. The screen names the bin and nothing else:
 * no item list, no quantities (seeing "7 expected" makes people count to 7).
 *
 *   1. scan the bin (must be this task's bin: wrong bin → warning here, 422 WRONG_LOCATION
 *      from the API)
 *   2. for each item found: scan it, type how many, Add. Scanning the same item again adds to
 *      its line (several cartons of one item).
 *   3. Confirm count. An empty list means "this bin is empty" (asked to confirm first).
 *
 * Nothing moves when the count is confirmed: the server records what was found next to what it
 * expected; a manager reviews and approves later. The list is a sessionStorage draft (Phase 8):
 * twenty items counted are not lost to a reload or a dead spot in the Wi-Fi.
 */
export function CountTaskScreen({ task }: { task: Task }) {
  const { can, session } = useAuth();
  const command = useTaskCommand(task.id);
  const next = useGoToNextTask();
  const active = task.status === 'OPEN' || task.status === 'IN_PROGRESS';
  const [draft, update, reset] = useTaskDraft<CountDraft>(
    task.id,
    () => ({ key: newKey(), bin: null, found: [] }),
    active,
  );
  const { bin, found } = draft;
  const [item, setItem] = useState<PickedRecord | null>(null);
  const [qty, setQty] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  const canWork = can(Permission.COUNTS_PERFORM);
  const mine = task.assignedTo?.id === session?.user.id;
  const takenByOther = task.status === 'IN_PROGRESS' && !mine;
  const wrongBin = Boolean(bin && bin.id !== task.fromLocation.id);
  const binOk = Boolean(bin && !wrongBin);

  async function run(kind: 'claim' | 'release') {
    try {
      await command.mutateAsync({ kind });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.error(err.detail ?? err.message);
    }
  }

  function addLine() {
    if (!item) return setErrors({ item: 'Scan the item' });
    const parsed = CountedQtySchema.safeParse(qty === '' ? Number.NaN : Number(qty));
    if (!parsed.success) return setErrors({ qty: parsed.error.issues[0]?.message ?? 'Invalid' });
    setErrors({});
    const existing = found.find((l) => l.item.id === item.id);
    if (existing) {
      const total = existing.qty + parsed.data;
      update((d) => ({
        found: d.found.map((l) => (l.item.id === item.id ? { ...l, qty: total } : l)),
      }));
      toast.info(`Added ${parsed.data} more ${item.code} (now ${total})`);
    } else {
      update((d) => ({ found: [...d.found, { item, qty: parsed.data }] }));
    }
    setItem(null);
    setQty('');
  }

  async function confirm() {
    setRootError(null);
    if (!bin)
      return setErrors({ scannedLocationId: `Scan the label of bin ${task.fromLocation.code}` });
    if (item || qty) return setErrors({ item: 'Add this item to the list first (or clear it)' });
    if (
      found.length === 0 &&
      !window.confirm(`Nothing in the list: confirm that ${task.fromLocation.code} is empty?`)
    ) {
      return;
    }
    setErrors({});
    try {
      await command.mutateAsync({
        kind: 'complete',
        key: draft.key,
        body: {
          scannedLocationId: bin.id,
          lines: found.map((l) => ({ itemId: l.item.id, countedQty: l.qty })),
        },
      });
      const recorded = found.length;
      reset();
      toast.success(`${task.fromLocation.code} counted: ${recorded} item(s) recorded`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      const map: Record<string, string> = {};
      for (const e of err.fieldErrors) map[e.path.replace(/^body\./, '')] ??= e.message;
      setErrors(map);
      // A line error (lines.2.itemId) is shown on that line; anything else as a banner.
      if (!map.scannedLocationId) setRootError(workErrorMessage(err));
    }
  }

  return (
    <section className="mx-auto max-w-xl space-y-6 ops:space-y-4">
      <BackToTasks />

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm p-5">
        <p className="text-sm text-slate-500">
          Count · {TASK_STATUS_LABELS[task.status]}
          {task.assignedTo && <> · {task.assignedTo.name}</>}
          {task.count && (
            <>
              {' '}
              · <SourceRef to={`/counts/${task.count.id}`} code={task.count.code} />
            </>
          )}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Count everything in this bin</h1>
        <div className="mt-4 rounded-md bg-emerald-50 p-4 text-center ring-1 ring-emerald-200">
          <div className="text-xs text-emerald-700 uppercase">
            {task.status === 'DONE' ? 'Counted' : 'Go to'}
          </div>
          <div className="font-mono text-4xl font-bold text-emerald-800">
            {task.fromLocation.code}
          </div>
        </div>
      </div>

      {task.status === 'DONE' && (
        <>
          <Alert tone="success">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="size-4" /> Counted. A manager will review the result.
            </span>
          </Alert>
          {canWork && (
            <div className="flex justify-end">
              <Button
                className="ops:w-full"
                onClick={() => void next.go('COUNT')}
                disabled={next.isPending}
              >
                Next task <ArrowRight />
              </Button>
            </div>
          )}
        </>
      )}
      {task.status === 'CANCELLED' && <Alert tone="warning">This count was cancelled.</Alert>}

      {active && canWork && takenByOther && (
        <Alert tone="warning">
          {task.assignedTo?.name} is counting this bin. Pick another task.
        </Alert>
      )}

      {active && canWork && !takenByOther && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white shadow-sm p-5">
          <RecordPicker
            label={`1. Scan bin ${task.fromLocation.code}`}
            type="location"
            value={bin}
            expectedId={task.fromLocation.id}
            onChange={(v) => {
              update({ bin: v });
              setErrors({});
            }}
            placeholder={`Scan ${task.fromLocation.code} label`}
            error={
              errors.scannedLocationId ??
              (wrongBin
                ? `Wrong bin: this is ${bin?.code}, go to ${task.fromLocation.code}`
                : undefined)
            }
          />

          {binOk && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-slate-800">
                2. Scan each item you find and type how many
              </legend>
              <div className="flex items-start gap-2 ops:flex-col ops:items-stretch">
                <div className="min-w-0 flex-1">
                  <RecordPicker
                    label="Item"
                    type="item"
                    value={item}
                    onChange={(v) => {
                      setItem(v);
                      setErrors({});
                    }}
                    error={errors.item}
                  />
                </div>
                <div className="flex items-start gap-2">
                  <TextField
                    label="How many"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    className="w-28 ops:flex-1"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addLine();
                      }
                    }}
                    error={errors.qty}
                  />
                  <Button variant="secondary" className="mt-6 ops:mt-7" onClick={addLine}>
                    <Plus /> Add
                  </Button>
                </div>
              </div>

              {found.length > 0 ? (
                <ul className="divide-y divide-slate-100 rounded-md ring-1 ring-slate-200">
                  {found.map((l, i) => (
                    <li key={l.item.id} className="px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0">
                          <span className="font-mono font-medium">{l.item.code}</span>
                          {l.item.detail && (
                            <span className="ml-2 text-xs text-slate-500">{l.item.detail}</span>
                          )}
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="text-lg font-semibold tabular-nums">{l.qty}</span>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-slate-500 hover:bg-slate-100 hover:text-red-700"
                            aria-label={`Remove ${l.item.code}`}
                            onClick={() =>
                              update((d) => ({
                                found: d.found.filter((x) => x.item.id !== l.item.id),
                              }))
                            }
                          >
                            <Trash2 />
                          </Button>
                        </span>
                      </div>
                      {(errors[`lines.${i}.itemId`] ?? errors[`lines.${i}.countedQty`]) && (
                        <p className="text-sm text-red-700">
                          {errors[`lines.${i}.itemId`] ?? errors[`lines.${i}.countedQty`]}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">
                  Nothing added yet. If the bin is empty, just confirm.
                </p>
              )}
            </fieldset>
          )}

          <WaitingForConnection show={command.isPaused} />
          {rootError && <Alert>{rootError}</Alert>}
          <div className="flex flex-wrap justify-end gap-2 ops:grid ops:grid-cols-2">
            {task.status === 'OPEN' && (
              <Button
                variant="secondary"
                onClick={() => void run('claim')}
                disabled={command.isPending}
              >
                Start
              </Button>
            )}
            {task.status === 'IN_PROGRESS' && (
              <Button
                variant="secondary"
                onClick={() => void run('release')}
                disabled={command.isPending}
              >
                Give back
              </Button>
            )}
            <Button onClick={() => void confirm()} disabled={command.isPending || !binOk}>
              {command.isPaused
                ? 'Waiting…'
                : command.isPending
                  ? 'Saving…'
                  : found.length === 0
                    ? 'Confirm: bin is empty'
                    : `Confirm count (${found.length} item${found.length === 1 ? '' : 's'})`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
