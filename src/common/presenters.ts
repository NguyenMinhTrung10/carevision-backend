import { Prisma } from '../generated/prisma/client';

export const ALERT_INCLUDE = {
  behaviorEvent: { include: { room: { include: { patients: true } }, camera: true } },
} satisfies Prisma.AlertInclude;

export type AlertFull = Prisma.AlertGetPayload<{ include: typeof ALERT_INCLUDE }>;

export function presentAlert(a: AlertFull) {
  const e = a.behaviorEvent;
  return {
    alert_id: a.id,
    status: a.status.toLowerCase(),
    created_at: a.createdAt,
    handled_at: a.handledAt,
    handled_by_id: a.handledById,
    escalated_at: a.escalatedAt,
    event: {
      event_id: e.eventId,
      event_type: e.eventType,
      severity: e.severity.toLowerCase(),
      // Điểm của model, CHƯA hiệu chỉnh: không phải xác suất thật.
      confidence: e.confidence,
      model: { name: e.modelName, version: e.modelVersion },
      occurred_at: e.occurredAt,
      room: { id: e.room.id, code: e.room.code, name: e.room.name },
      patients: e.room.patients.map((p) => p.pseudonymCode),
      camera: { id: e.camera.id, code: e.camera.code, name: e.camera.name },
      // Ảnh không công khai: phải gọi kèm access token.
      snapshot_url: e.snapshotKey ? `/api/v1/events/${e.eventId}/snapshot` : null,
    },
  };
}
