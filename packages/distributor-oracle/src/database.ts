import * as anchor from "@anchor-lang/core";
import { HeliumEntityManager } from "@helium/idls/lib/types/helium_entity_manager";
import { LazyDistributor } from "@helium/idls/lib/types/lazy_distributor";
import { PublicKey } from "@solana/web3.js";

export enum DeviceType {
  IOT = "iot",
  MOBILE = "mobile",
}

export interface Database {
  getTotalRewards(): Promise<string>;
  getCurrentRewardsByEntity: (entityKey: string) => Promise<string>;
  getCurrentRewards: (asset: PublicKey) => Promise<string>;
  getRewardsByOwner: (
    owner: string
  ) => Promise<{ lifetime: string; pending: string }>;
  getRewardsByDestination: (
    destination: string
  ) => Promise<{ lifetime: string; pending: string }>;
  getBulkRewards: (entityKeys: string[]) => Promise<Record<string, string>>;
  getActiveDevices(type?: DeviceType): Promise<number>;
  getRewardableEntities(
    wallet: PublicKey,
    limit: number,
    batchNumber?: number,
    createIfMissing?: boolean
  ): Promise<{
    entities: Pick<RewardableEntity, "keyToAsset">[];
    nextBatchNumber: number;
  }>;
  getRewardableEntitiesByDestination(
    destination: PublicKey,
    limit: number,
    batchNumber?: number,
    createIfMissing?: boolean
  ): Promise<{
    entities: Pick<RewardableEntity, "keyToAsset">[];
    nextBatchNumber: number;
  }>;
  getKeyToAsset(
    address: PublicKey,
    dao: PublicKey
  ): Promise<KeyToAssetRecord | null>;
}

export type KeyToAssetRecord = {
  address: string;
  dao: string;
  asset: string;
  entityKey: Buffer;
  encodedEntityKey: string | null;
};

export type KeyToAssetV0 =
  anchor.IdlAccounts<HeliumEntityManager>["keyToAssetV0"] & {
    address: PublicKey;
  };

export type RecipientV0 = anchor.IdlAccounts<LazyDistributor>["recipientV0"] & {
  address: PublicKey;
};

export type RewardableEntity = {
  keyToAsset: PublicKey;
  recipient: PublicKey;
  lifetimeReward: string;
  pendingReward: string;
};
