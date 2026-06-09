import assert from 'node:assert/strict'
import { defaultShardingRouter, routeSqlBlocks } from '../server/sharding-router.mjs'

function assertRoute(userId, expected) {
  const route = defaultShardingRouter.routeUser(userId)
  assert.equal(route.groups.leoao_user_coupon.database, expected.couponDb)
  assert.equal(route.groups.leoao_user_coupon.tables.user_coupon.table, expected.userCoupon)
  assert.equal(route.groups.lefit_prize.database, expected.prizeDb)
  assert.equal(route.groups.lefit_prize.tables.prize_record.table, expected.prizeRecord)
  assert.equal(route.groups.lefit_prize.tables.score_account.table, expected.scoreAccount)
  assert.equal(route.groups.lefit_prize.tables.score_record.table, expected.scoreRecord)
  assert.equal(route.groups.lefit_prize.tables.operation_record.table, expected.operationRecord)
}

assertRoute(1800702, {
  couponDb: 'leoao_user_coupon_4',
  userCoupon: 'user_coupon_2',
  prizeDb: 'lefit_prize_3',
  prizeRecord: 'prize_record_14',
  scoreAccount: 'score_account_2',
  scoreRecord: 'score_record_14',
  operationRecord: 'operation_record_30'
})

assertRoute(1851919, {
  couponDb: 'leoao_user_coupon_4',
  userCoupon: 'user_coupon_3',
  prizeDb: 'lefit_prize_0',
  prizeRecord: 'prize_record_15',
  scoreAccount: 'score_account_3',
  scoreRecord: 'score_record_15',
  operationRecord: 'operation_record_15'
})

assertRoute(1851951, {
  couponDb: 'leoao_user_coupon_4',
  userCoupon: 'user_coupon_3',
  prizeDb: 'lefit_prize_2',
  prizeRecord: 'prize_record_15',
  scoreAccount: 'score_account_3',
  scoreRecord: 'score_record_15',
  operationRecord: 'operation_record_15'
})

const routed = routeSqlBlocks(
  [
    {
      database: 'mysql',
      tables: ['score_record_15', 'score', 'score_account_3'],
      description: '用户乐币扣减流水与账户',
      statements: [
        'SELECT * FROM `lefit_prize_2`.`score_record_15` WHERE `user_id` = 1851919;',
        'SELECT * FROM score_account WHERE user_id = 1851919;'
      ]
    }
  ],
  '1851919的乐币消耗查询'
)

assert.equal(routed.changed, true)
assert.equal(routed.sqlBlocks[0].database, 'lefit_prize_0')
assert.deepEqual(routed.sqlBlocks[0].tables, ['score_record_15', 'score_account_3', 'score'])
assert.match(routed.sqlBlocks[0].description, /db: lefit_prize_0/)
assert.match(routed.sqlBlocks[0].statements[0], /-- 分片路由：user_id=1851919/)
assert.match(routed.sqlBlocks[0].statements[0], /`lefit_prize_0`\.`score_record_15`/)
assert.match(routed.sqlBlocks[0].statements[1], /`lefit_prize_0`\.`score_account_3`/)

console.log(JSON.stringify({ ok: true, checkedUsers: [1800702, 1851919, 1851951] }))
