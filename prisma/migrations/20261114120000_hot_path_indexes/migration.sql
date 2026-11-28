-- CreateIndex
CREATE INDEX "appointments_customerId_scheduledAt_idx" ON "appointments"("customerId", "scheduledAt");

-- CreateIndex
CREATE INDEX "appointments_petId_status_idx" ON "appointments"("petId", "status");

-- CreateIndex
CREATE INDEX "appointments_kennelId_status_idx" ON "appointments"("kennelId", "status");

-- CreateIndex
CREATE INDEX "appointments_status_scheduledAt_idx" ON "appointments"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "visit_events_appointmentId_idx" ON "visit_events"("appointmentId");

-- CreateIndex
CREATE INDEX "appointment_status_history_appointmentId_changedAt_idx" ON "appointment_status_history"("appointmentId", "changedAt");

-- CreateIndex
CREATE INDEX "appointment_status_history_changedAt_idx" ON "appointment_status_history"("changedAt");

