// Photos of a feedback report, for feedback.html and the form in settings.html.
(function () {
    const MAX_PHOTOS = 5, MAX_BYTES = 5 * 1024 * 1024, TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']; // as the server
    const words = (key, count) => i18n.t(key).replace('%d', count);

    window.FeedbackPhotos = {
        /** Puts the chosen files into photos. Returns the sentence about those that will not do, or ''. */
        add(files, photos) {
            const good = [...files].filter(file => TYPES.includes(file.type) && file.size <= MAX_BYTES);
            photos.push(...good.slice(0, MAX_PHOTOS - photos.length));
            return good.length < files.length ? words('feedback_photo_skipped', files.length - good.length) : '';
        },

        /** Returns { sent, missing, text }. sent 0: nothing was stored, the photos can be sent again. */
        async send(feedbackId, user, photos) {
            const form = new FormData();
            form.append('deviceId', user?.deviceId || 'web-portal');
            form.append('deviceSecret', user?.deviceSecret || '');
            photos.forEach(file => form.append('photos', file));
            let answer = {};
            try {
                answer = await (await fetch(`${API_BASE}/api/feedback/${feedbackId}/photos`, { method: 'POST', body: form })).json();
            } catch (err) {
                console.warn('[Feedback] photos:', err.message);
            }
            const sent = answer.success ? answer.count || 0 : 0, missing = photos.length - sent;
            const text = sent === 0 ? words(answer.code === 'photo_refused' ? 'feedback_photo_refused' : 'feedback_photo_failed')
                : words('feedback_photo_uploaded', sent) + (missing > 0 ? ' · ' + words('feedback_photo_missing', missing) : '');
            return { sent, missing, text };
        },
    };
})();
