import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  OVERRIDE_REASON_LABELS,
  OVERRIDE_REASONS,
  Permission,
  TASK_STATUS_LABELS,
  type FieldError,
  type OverrideReason,
  type Task,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { workErrorMessage } from '../../lib/network';
import { useAuth } from '../auth/use-auth';
import { newKey } from '../inbound/api';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useTaskCommand } from './api';
import { useTaskDraft } from './task-draft';
import { BackToTasks, SourceRef, WaitingForConnection } from './task-screen-parts';
import { useGoToNextTask } from './use-go-to-next-task';

interface PutawayDraft {
  key: string;
  bin: PickedRecord | null;
  reason: OverrideReason | '';
  note: string;
}

/**
 * One putaway task, laid out for a phone on the warehouse floor: what to move, from where, and
 * — in large type — which bin the system suggests. The operator walks there and scans the bin.
 *
 *   scanned bin = suggested  → Confirm moves the stock (one MOVE, two ledger entries)
 *   scanned bin ≠ suggested  → a reason is asked first (bin full / damaged / blocked / other)
 *
 * The API checks the same rules; this screen only asks for the reason up front instead of
 * after a round trip. Scans, reason, note and the Idempotency-Key are a sessionStorage draft.
 */
export function PutawayScreen({ task }: { task: Task }) {
  const { can, session } = useAuth();
  const command = useTaskCommand(task.id);
  const next = useGoToNextTask();
  const active = task.status === 'OPEN' || task.status === 'IN_PROGRESS';
  const [draft, update, reset] = useTaskDraft<PutawayDraft>(
    task.id,
    () => ({ key: newKey(), bin: null, reason: '', note: '' }),
    active,
  );
  const { bin, reason, note } = draft;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  // Same rule as the API (task.service WORK_PERMISSION): receivers put away.
  const canWork = can(Permission.INBOUND_RECEIVE);
  const mine = task.assignedTo?.id === session?.user.id;
  const takenByOther = task.status === 'IN_PROGRESS' && !mine;
  const overriding = Boolean(bin && task.suggestedLocation && bin.id !== task.suggestedLocation.id);

  const show = (list: FieldError[]) =>
    setErrors(Object.fromEntries(list.map((e) => [e.path.replace(/^body\./, ''), e.message])));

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
    if (!bin) return setErrors({ toLocationId: 'Scan the bin you put the stock in' });
    if (overriding && !reason)
      return setErrors({ overrideReason: 'Choose why you used another bin' });
    if (reason === 'OTHER' && !note.trim()) return setErrors({ note: 'Explain why in the note' });
    setErrors({});
    try {
      const done = await command.mutateAsync({
        kind: 'complete',
        key: draft.key,
        body: {
          toLocationId: bin.id,
          overrideReason: overriding && reason ? reason : null,
          note: note.trim() || null,
        },
      });
      reset();
      toast.success(`Put away ${done.qty} × ${done.sku} in ${done.toLocation?.code ?? bin.code}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      show(err.fieldErrors);
      if (err.fieldErrors.length === 0) setRootError(workErrorMessage(err));
    }
  }

  return (
    <section className="mx-auto max-w-xl space-y-6 ops:space-y-4">
      <BackToTasks />

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm p-5">
        <p className="text-sm text-slate-500">
          Putaway · {TASK_STATUS_LABELS[task.status]}
          {task.assignedTo && <> · {task.assignedTo.name}</>}
          {task.asn && (
            <>
              {' '}
              · <SourceRef to={`/inbound/${task.asn.id}`} code={task.asn.code} />
            </>
          )}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">
          <span className="tabular-nums">{task.qty}</span> ×{' '}
          <span className="font-mono">{task.sku}</span>
        </h1>
        <p className="text-slate-600">{task.itemName}</p>

        <div className="mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-center">
          <div className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="text-xs text-slate-500 uppercase">From</div>
            <div className="font-mono text-xl font-semibold">{task.fromLocation.code}</div>
          </div>
          <ArrowRight className="size-6 text-slate-400" aria-hidden />
          <div className="rounded-md bg-emerald-50 p-3 ring-1 ring-emerald-200">
            <div className="text-xs text-emerald-700 uppercase">
              {task.status === 'DONE' ? 'Put in' : 'Go to'}
            </div>
            <div className="font-mono text-3xl font-bold text-emerald-800">
              {task.toLocation?.code ?? task.suggestedLocation?.code ?? 'any storage bin'}
            </div>
          </div>
        </div>
      </div>

      {task.status === 'DONE' && (
        <>
          <Alert tone="success">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="size-4" /> Done
              {task.overrideReason && (
                <> · used another bin: {OVERRIDE_REASON_LABELS[task.overrideReason]}</>
              )}
            </span>
          </Alert>
          {canWork && (
            <div className="flex justify-end">
              <Button
                className="ops:w-full"
                onClick={() => void next.go('PUTAWAY')}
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
          {task.status === 'OPEN' && (
            <p className="text-sm text-slate-600">
              Press <strong>Start</strong> so nobody else takes it, or just scan the bin.
            </p>
          )}
          <RecordPicker
            label="Scan the bin"
            type="location"
            value={bin}
            expectedId={task.suggestedLocation?.id}
            onChange={(v) => {
              update({ bin: v, reason: '' });
              setErrors({});
            }}
            placeholder={`Scan ${task.suggestedLocation?.code ?? 'the bin'} label`}
            error={errors.toLocationId}
          />
          {overriding && (
            <SelectField
              label={`Why not ${task.suggestedLocation?.code}?`}
              placeholder="Choose a reason…"
              value={reason}
              onChange={(e) => update({ reason: e.target.value as OverrideReason | '' })}
              options={OVERRIDE_REASONS.map((r) => ({
                value: r,
                label: OVERRIDE_REASON_LABELS[r],
              }))}
              error={errors.overrideReason}
            />
          )}
          {(overriding || note) && (
            <TextField
              label={reason === 'OTHER' ? 'Note' : 'Note (optional)'}
              value={note}
              onChange={(e) => update({ note: e.target.value })}
              error={errors.note}
            />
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
            <Button onClick={() => void confirm()} disabled={command.isPending}>
              {command.isPaused ? 'Waiting…' : command.isPending ? 'Saving…' : 'Confirm putaway'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
