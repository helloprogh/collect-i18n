import type { DecodedMarker } from '@collect-i18n/marker';

export interface KeyBinding {
  key: string;
  element: Element;
  source: 'text' | 'attribute';
  attribute?: string;
  marker: DecodedMarker;
  text: string;
}
export interface KeyEntry {
  key: string;
  bindings: Set<KeyBinding>;
  status: 'pending' | 'captured';
  capturedAt?: number;
}
export interface KeyTargetSnapshot {
  key: string;
  element: Element;
  source: 'text' | 'attribute';
  attribute?: string;
  rect: { x: number; y: number; width: number; height: number };
  text: string;
  route: string;
  evidenceGrade: 'A';
  evidenceProof: 'key-marker';
  visible: true;
}
export interface KeyRegistryApi {
  register(binding: KeyBinding): void;
  removeElement(element: Element): void;
  get(key: string): KeyEntry | undefined;
  getVisibleTargets(key: string): KeyTargetSnapshot[];
  getAllVisibleTargets(): KeyTargetSnapshot[];
  getPendingKeys(): string[];
  markCaptured(key: string): void;
  snapshot(): Array<{ key: string; status: 'pending' | 'captured'; bindingCount: number }>;
  destroy(): void;
}
