import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Permission, TASK_STATUS_LABELS, type Task } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api-client';
import { workErrorMessage } from '../../lib/network';
import { useAuth } from '../auth/use-auth';
import { newKey } from '../inbound/api';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useTaskCommand } from './api';
import { useTaskDraft } from './task-draft';
import { BackToTasks, SourceRef, WaitingForConnection } from './task-screen-parts';
import { useGoToNextTask } from './use-go-to-next-task';

interface PickDraft {
  key: string;
  bin: PickedRecord | null;
  item: PickedRecord | null;
}

/**
 * One pick task: take N units of an item out of a storage bin and bring them to staging.
 * The operator scans the bin, then the item. Both must match the task (the API checks too:
 * 422 WRONG_LOCATION / WRONG_ITEM), the scan-to-confirm habit that stops wrong-item
 * shipments. Confirm posts one PICK movement: on-hand and the reservation move to staging.
 *
 * The scans and the Idempotency-Key are a draft kept in sessionStorage (Phase 8): a reload or
 * a dropped connection doesn't lose them, and a repeated Confirm reuses the same key.
 */
export function PickScreen({ task }: { task: Task }) {
  const { can, session } = useAuth();
  const command = useTaskCommand(task.id);
  const next = useGoToNextTask();
  const active = task.status === 'OPEN' || task.status === 'IN_PROGRESS';
  const [draft, update, reset] = useTaskDraft<PickDraft>(
    task.id,
    () => ({ key: newKey(), bin: null, item: null }),
    active,
  );
  const { bin, item } = draft;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  const canWork = can(Permission.OUTBOUND_FULFIL);
  const mine = task.assignedTo?.id === session?.user.id;
  const takenByOther = task.status === 'IN_PROGRESS' && !mine;
  // Instant feedback on the floor; the API makes the same checks.
  const wrongBin = Boolean(bin && bin.id !== task.fromLocation.id);
  const wrongItem = Boolean(item && item.id !== task.itemId);

  async function run(kind: 'claim' | 'release') {
    try {
      await command.mutateAsync({ kind });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.error(err.detail ?? err.message);
    }
  }

  async function confirm() {
    setRootError(null);
    const missing: Record<string, string> = {};
    if (!bin) missing.scannedLocationId = `Scan the label of bin ${task.fromLocation.code}`;
    if (!item) missing.scannedItemId = `Scan the barcode of ${task.sku}`;
    if (!bin || !item) return setErrors(missing);
    setErrors({});
    try {
      const done = await command.mutateAsync({
        kind: 'complete',
        key: draft.key,
        body: { scannedLocationId: bin.id, scannedItemId: item.id },
      });
      reset();
      toast.success(`Picked ${done.qty} × ${done.sku} → ${done.toLocation?.code ?? 'staging'}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      setErrors(
        Object.fromEntries(err.fieldErrors.map((e) => [e.path.replace(/^body\./, ''), e.message])),
      );
      if (err.fieldErrors.length === 0) setRootError(workErrorMessage(err));
    }
  }

  return (
    <section className="mx-auto max-w-xl space-y-6 ops:space-y-4">
      <BackToTasks />

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm p-5">
        <p className="text-sm text-slate-500">
          Pick · {TASK_STATUS_LABELS[task.status]}
          {task.assignedTo && <> · {task.assignedTo.name}</>}
          {task.order && (
            <>
              {' '}
              · <SourceRef to={`/outbound/${task.order.id}`} code={task.order.code} />
            </>
          )}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">
          Pick <span className="tabular-nums">{task.qty}</span> ×{' '}
          <span className="font-mono">{task.sku}</span>
        </h1>
        <p className="text-slate-600">{task.itemName}</p>

        <div className="mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-center">
          <div className="rounded-md bg-emerald-50 p-3 ring-1 ring-emerald-200">
            <div className="text-xs text-emerald-700 uppercase">
              {task.status === 'DONE' ? 'Picked from' : 'Go to'}
            </div>
            <div className="font-mono text-3xl font-bold text-emerald-800">
              {task.fromLocation.code}
            </div>
          </div>
          <ArrowRight className="size-6 text-slate-400" aria-hidden />
          <div className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="text-xs text-slate-500 uppercase">
              {task.status === 'DONE' ? 'Brought to' : 'Bring to'}
            </div>
            <div className="font-mono text-xl font-semibold">
              {task.toLocation?.code ?? task.suggestedLocation?.code ?? 'staging'}
            </div>
          </div>
        </div>
      </div>

      {task.status === 'DONE' && (
        <>
          <Alert tone="success">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="size-4" /> Picked and in staging
            </span>
          </Alert>
          {canWork && (
            <div className="flex justify-end">
              <Button
                className="ops:w-full"
                onClick={() => void next.go('PICK')}
                disabled={next.isPending}
              >
                Next task <ArrowRight />
              </Button>
            </div>
          )}
        </>
      )}

      {active && canWork && takenByOther && (
        <Alert tone="warning">{task.assignedTo?.name} is doing this task. Pick another one.</Alert>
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
          <RecordPicker
            label={`2. Scan item ${task.sku}`}
            type="item"
            value={item}
            expectedId={task.itemId}
            onChange={(v) => {
              update({ item: v });
              setErrors({});
            }}
            placeholder={`Scan ${task.sku} barcode`}
            error={
              errors.scannedItemId ??
              (wrongItem ? `Wrong item: this is ${item?.code}, pick ${task.sku}` : undefined)
            }
          />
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
            <Button onClick={() => void confirm()} disabled={command.isPending}>
              {command.isPaused ? 'Waiting…' : command.isPending ? 'Saving…' : 'Confirm pick'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
