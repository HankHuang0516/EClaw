// 看板 #963 Muse 共好圈規章設定值：單一設定來源，規章頁數字一律讀這裡，不寫死多處。
(function (root) {
  root.COOP_RULES_CONFIG = {
    version: 'v27',
    updatedAt: '2027-01-01',
    joinPoints: 30,
    monthlyPoints: 30,
    stackJoinMonth: false,
    postCost: 10,
    feedbackPoints: 3,
    pointsCarryOver: true,
    starterFollowerThreshold: null,
    firstPauseDays: 7,
    appealDays: 7,
    exitPointsVoid: true,
    leaderboardRemoveSameDay: false,
    ledgerKeepMonths: 6,
    maxFeedbackPerDay: 10,
    maxPostsPerDay: 2,
    noLinkPostDays: 7,
    sameLinkDays: 7,
    fixHours: 24,
    minIntervalMinutes: 10,
    questionsGraceDays: 7
  };
})(typeof window !== 'undefined' ? window : globalThis);
