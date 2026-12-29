// The little the operations need from Paseo.
export interface Host {
  projects(): Promise<{ id: string; name: string; path: string }[]>;
  /** The Paseo project an agent works in, or null if unknown. */
  projectOfAgent(agentId: string): Promise<string | null>;
  /** Throws if the host does not offer this `provider/model`. */
  checkProvider(provider: string): Promise<void>;
}
