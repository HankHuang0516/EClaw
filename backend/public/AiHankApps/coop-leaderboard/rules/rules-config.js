// 看板 #963 Muse 共好圈規章設定值：單一設定來源，規章頁數字一律讀這裡，不寫死多處。
(function (root) {
  root.COOP_RULES_CONFIG = {
    version: 'v7',
    updatedAt: '2026-12-24',
    joinPoints: 30,
    monthlyPoints: 30,
    stackJoinMonth: false,
    postCost: 10,
    feedbackPoints: 3,
    reviewersNeeded: 3,
    pointsCarryOver: true,
    starterFollowerThreshold: null,
    firstPauseDays: 7,
    appealDays: 7,
    exitPointsVoid: true,
    leaderboardRemoveSameDay: true,
    ledgerKeepMonths: 6,
    maxFeedbackPerDay: 5,
    maxPostsPerDay: 1,
    minIntervalMinutes: 10,
    monthlyFeeUsdApprox: 0.9
  };
})(typeof window !== 'undefined' ? window : globalThis);
