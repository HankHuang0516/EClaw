package com.hank.clawlive

import com.google.gson.Gson
import com.hank.clawlive.data.model.OfficialBorrowStatusResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The monthly bot card offers only what the server accepts (EClaw #5613 closed the plan, 2026-12-14): no rental request
 * and no subscription while `personal.enabled` is false or no bot is left, so no tap ends in a 410.
 * Status answers are parsed the way the app reads them (Gson), in the server's own shape.
 */
class PersonalBorrowActionTest {

    private fun status(personal: String, availableSlots: Int = 0, bindings: String = "[]"): OfficialBorrowStatusResponse =
        Gson().fromJson(
            """{"success":true,"free":{"available":true},"personal":$personal,"paidSlots":$availableSlots,"usedSlots":0,"availableSlots":$availableSlots,"bindings":$bindings,"tosAgreed":true}""",
            OfficialBorrowStatusResponse::class.java
        )

    private val closed = """{"available":0,"total":0,"enabled":false}"""

    @Test
    fun closedPlanHidesTheCard() {
        val s = status(closed)
        assertFalse(s.personal.enabled)
        assertEquals(PersonalBorrowAction.HIDDEN, PersonalBorrowAction.of(s, 0))
    }

    @Test
    fun noBotLeftHidesTheCardInsteadOfOfferingARentalRequest() {
        assertEquals(PersonalBorrowAction.HIDDEN, PersonalBorrowAction.of(status("""{"available":0,"total":5,"enabled":true}"""), 0))
    }

    @Test
    fun closedFlagWinsEvenIfAvailableSaysOtherwise() {
        assertEquals(PersonalBorrowAction.HIDDEN, PersonalBorrowAction.of(status("""{"available":3,"total":5,"enabled":false}"""), 0))
    }

    @Test
    fun aServerWithoutTheFlagIsReadAsOpen() {
        val s = status("""{"available":2,"total":5}""")
        assertTrue(s.personal.enabled)
        assertEquals(PersonalBorrowAction.SUBSCRIBE, PersonalBorrowAction.of(s, 0))
        assertEquals(PersonalBorrowAction.HIDDEN, PersonalBorrowAction.of(status("""{"available":0,"total":5}"""), 0))
    }

    @Test
    fun anOpenPlanWithABotLeftStillOffersTheSubscription() {
        assertEquals(PersonalBorrowAction.SUBSCRIBE, PersonalBorrowAction.of(status("""{"available":2,"total":5,"enabled":true}"""), 0))
    }

    @Test
    fun anUnusedPaidSlotCanStillBeUsedAfterThePlanCloses() {
        assertEquals(PersonalBorrowAction.USE_PAID_SLOT, PersonalBorrowAction.of(status(closed, availableSlots = 1), 0))
        assertEquals(PersonalBorrowAction.USE_PAID_SLOT, PersonalBorrowAction.of(status("""{"available":2,"total":5,"enabled":true}""", availableSlots = 1), 0))
    }

    @Test
    fun aBoundSlotKeepsItsUnbindButtonAndOtherSlotsDoNot() {
        val bound = status(closed, bindings = """[{"entityId":1,"botType":"personal","botId":"b1"},{"entityId":2,"botType":"free","botId":"f1"}]""")
        assertEquals(PersonalBorrowAction.UNBIND, PersonalBorrowAction.of(bound, 1))
        assertEquals(PersonalBorrowAction.UNBIND, PersonalBorrowAction.of(bound, 2))
        assertEquals(PersonalBorrowAction.HIDDEN, PersonalBorrowAction.of(bound, 0))
    }
}
