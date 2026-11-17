import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class ActionService {
  async sendAction(action: string, payload: Record<string, unknown>) {
    return {
      action,
      payload,
      status: 'accepted',
      correlationId: 'placeholder-correlation-id',
    };
  }
}
