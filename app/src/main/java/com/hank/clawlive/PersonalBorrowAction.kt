package com.hank.clawlive

import com.hank.clawlive.data.model.OfficialBorrowStatusResponse

/**
 * What the monthly (personal) official bot card offers for one entity slot.
 *
 * The monthly plan was closed on the server (EClaw #5613, 2026-12-14): `/api/official-borrow/status` then reports
 * `personal.enabled = false` and `available = 0`, and the server answers a new subscription, a new paid slot and a
 * rental request with 410. So while the plan is closed, or no bot is left, the card offers none of those and is hidden,
 * instead of a button whose tap ends in a 410. What still works stays: unbinding a bot already bound to this slot, and
 * binding with a paid slot the device already has and has not used (the server still lets that through; if no bot is
 * free it answers sold_out, which the screen already shows).
 */
enum class PersonalBorrowAction {
    /** This slot already has an official binding (free or monthly): the button unbinds it. */
    UNBIND,

    /** Bind with a paid slot the device already has. */
    USE_PAID_SLOT,

    /** Subscribe through Google Play, then bind: only while the plan is open and a bot is left. */
    SUBSCRIBE,

    /** Nothing the server would accept: the monthly card is hidden. */
    HIDDEN;

    companion object {
        fun of(status: OfficialBorrowStatusResponse, entityId: Int): PersonalBorrowAction {
            if (status.bindings.any { it.entityId == entityId }) return UNBIND
            if (status.availableSlots > 0) return USE_PAID_SLOT
            val open = status.personal.enabled && status.personal.available > 0
            return if (open) SUBSCRIBE else HIDDEN
        }
    }
}
