'use strict';

/**
 * While an entity is rented out its conversation belongs to the renter. The
 * owner's device sees that it works (state, level, time), not what it says.
 */
const isRentedOut = entity => entity?.rental_status === 'leased_out';

/** The last message as the entity's own device may read it. Always text: the app has no "none". */
const ownerMessage = entity => (isRentedOut(entity) ? '' : entity.message);

module.exports = { isRentedOut, ownerMessage };
