import client from "prom-client";

// Create a Registry which registers the metrics
export const register = new client.Registry();

// Add a default label which is added to all metrics
register.setDefaultLabels({
  app: "solana-monitor",
});

export const supplyGauge = new client.Gauge({
  name: "solana_mint_supply",
  help: "Supply of this mint",
  labelNames: ["name", "address"],
});
register.registerMetric(supplyGauge);

export const balanceGauge = new client.Gauge({
  name: "solana_account_balance",
  help: "Balance of this account",
  labelNames: ["name", "address", "type", "is_maker"],
});
register.registerMetric(balanceGauge);

export const circuitBreakerLimitGauge = new client.Gauge({
  name: "solana_circuit_breaker_limit",
  help: "The limit of this circuit breaker",
  labelNames: ["name"],
});
register.registerMetric(circuitBreakerLimitGauge);

export const circuitBreakerLevel = new client.Gauge({
  name: "solana_circuit_breaker_level",
  help: "The current level of this circuit breaker",
  labelNames: ["name"],
});
register.registerMetric(circuitBreakerLevel);

export const totalRewardsGauge = new client.Gauge({
  name: "helium_recipient_total_rewards",
  help: "The total rewards claimed in all recipients",
  labelNames: ["dnt_mint"],
});
register.registerMetric(totalRewardsGauge);

export const realVeTokensGauge = new client.Gauge({
  name: "helium_real_delegated_ve_tokens",
  help: "The total ve tokens for this mint in sql",
  labelNames: ["dnt_mint"],
});
register.registerMetric(realVeTokensGauge);

export const approxVeTokensGauge = new client.Gauge({
  name: "helium_approx_delegated_ve_tokens",
  help: "The total ve tokens for this mint on-chain",
  labelNames: ["dnt_mint"],
});
register.registerMetric(approxVeTokensGauge);

export const realFallRateGauge = new client.Gauge({
  name: "helium_real_delegated_fall_rate",
  help: "The total ve tokens fall rate for this mint in sql",
  labelNames: ["dnt_mint"],
});
register.registerMetric(realFallRateGauge);

export const approxFallRateGauge = new client.Gauge({
  name: "helium_approx_delegated_fall_rate",
  help: "The total ve tokens fall rate for this mint on-chain",
  labelNames: ["dnt_mint"],
});
register.registerMetric(approxFallRateGauge);

export const delegationsGauge = new client.Gauge({
  name: "helium_delegations",
  help: "The total number of delegations",
  labelNames: ["dnt_mint"],
});
register.registerMetric(delegationsGauge);

export const oraclePrice = new client.Gauge({
  name: "solana_price_oracle_price",
  help: "The current price set by a price oracle wallet",
  labelNames: ["oracle", "wallet"],
});
register.registerMetric(oraclePrice);

export const oracleTimeSinceSubmitted = new client.Gauge({
  name: "solana_price_oracle_time_since_submitted",
  help: "The time since this oracle has submitted a price",
  labelNames: ["oracle", "wallet"],
});
register.registerMetric(oracleTimeSinceSubmitted);

export const pythPublishTime = new client.Gauge({
  name: "solana_pyth_publish_time",
  help: "Unix publish time of this pyth feed; feed is stale when time() - this exceeds 600s",
  labelNames: ["name", "address"],
});
register.registerMetric(pythPublishTime);

export const autoTopOffTaskTrigger = new client.Gauge({
  name: "solana_auto_top_off_task_trigger",
  help:
    "Unix trigger time of the tuktuk task this auto top off leg (dc, hnt, or the dca it " +
    "funded) points at, or 0 when none is scheduled; a healthy leg always points at a " +
    "future trigger, so the leg is stalled once time() - this is positive for longer " +
    "than crank latency",
  labelNames: ["name", "leg", "address"],
});
register.registerMetric(autoTopOffTaskTrigger);

export const fallRateHeadroomGauge = new client.Gauge({
  name: "helium_subdao_fall_rate_headroom",
  help:
    "Sub DAO vehnt_fall_rate minus the fall rate corrections still queued in its " +
    "epoch infos, in raw on-chain units. Near zero is healthy; below zero the end " +
    "epoch that applies the last corrections fails",
  labelNames: ["dnt_mint"],
});
register.registerMetric(fallRateHeadroomGauge);

export const vehntLastCalculatedGauge = new client.Gauge({
  name: "helium_subdao_vehnt_last_calculated_ts",
  help:
    "Unix time the sub DAO veHNT was last recalculated; end epoch has stalled " +
    "once time() - this exceeds two days",
  labelNames: ["dnt_mint"],
});
register.registerMetric(vehntLastCalculatedGauge);
