import { ORDER_STATUS_LABELS, type OrderStatus } from '@wms/shared';
import { Badge } from '../../components/ui/badge';

const TONE: Record<OrderStatus, 'neutral' | 'blue' | 'amber' | 'green' | 'red'> = {
  OPEN: 'neutral',
  PARTIALLY_ALLOCATED: 'amber',
  ALLOCATED: 'blue',
  PICKING: 'amber',
  PICKED: 'blue',
  SHIPPED: 'green',
  CANCELLED: 'red',
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <Badge tone={TONE[status]}>{ORDER_STATUS_LABELS[status]}</Badge>;
}
