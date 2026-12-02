import type { GemSetup, OptimizeRequest } from '../types/api';
import { allStacksToInventoryItems, type InventoryGemStack } from '../types/inventory';
import { dormantContribution } from './gemPowerCost';

/**
 * Builds the optimizer request for a gear setup and inventory. Dormant gems
 * re-enter the inventory as regular copies, and the gem power stored in them
 * is spent back from the pool, so the pool can go negative when the player's
 * raw pool is smaller than the stored power.
 */
export function buildOptimizeRequest(setup: { gemSetup: GemSetup; gemPower: number; stacks: InventoryGemStack[] }): OptimizeRequest {
  const dormantPower = setup.stacks.reduce((sum, stack) => sum + dormantContribution(stack), 0);
  return {
    gem_power: setup.gemPower - dormantPower,
    gem_setup: setup.gemSetup,
    inventory: allStacksToInventoryItems(setup.stacks),
  };
}
