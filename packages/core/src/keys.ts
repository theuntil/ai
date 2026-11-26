/** Redis anahtar ve kanal adları — geçit ve panel aynı isimleri kullanır */
export const REDIS = {
  /** Panel bir ayarı değiştirince yayınlar; geçit önbelleğini tazeler */
  configChannel: "aip:config:changed",
  /** Her geçit örneği canlı kuyruk durumunu buraya yazar (TTL'li) */
  liveKey: (instance: string) => `aip:live:${instance}`,
  livePattern: "aip:live:*",
  /** Yeni iş bırakıldı: işçiler hemen uyansın */
  jobsChannel: "aip:jobs:new",
  /** Dakikalık hız sınırı sayacı */
  rate: (scope: string, id: string, minute: number) => `aip:rl:${scope}:${id}:${minute}`,
} as const;
