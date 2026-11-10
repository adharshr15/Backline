import { useState } from 'react';
import { Show, rsvpShow, unrsvpShow, repostShow, unrepostShow } from '@/services/show.service';
import type { FeedProfileType } from '@/services/feed.service';

type Profile = { type: FeedProfileType; id: string };

/** Whether the profile is in one of a show's per-type id lists. */
export function isOnShowList(show: Show, list: 'rsvp' | 'repost', { type, id }: Profile) {
    const ids =
        list === 'rsvp'
            ? type === 'band' ? show.rsvpBands : type === 'venue' ? show.rsvpVenues : show.rsvpUsers
            : type === 'band' ? show.repostedByBands : type === 'venue' ? show.repostedByVenues : show.repostedByUsers;
    return !!ids?.some(p => p.id === id);
}

/** RSVP and repost state for one show as the active profile, toggled optimistically. */
export function useShowEngagement(show: Show, profile?: Profile) {
    const serverState = (list: 'rsvp' | 'repost') => !!profile && isOnShowList(show, list, profile);

    const [rsvped, setRsvped] = useState(() => serverState('rsvp'));
    const [reposted, setReposted] = useState(() => serverState('repost'));

    // Re-seed during render (not in an effect) when a fresh show or a
    // different profile arrives.
    const profileKey = profile ? `${profile.type}:${profile.id}` : '';
    const [seededFor, setSeededFor] = useState({ show, profileKey });
    if (seededFor.show !== show || seededFor.profileKey !== profileKey) {
        setSeededFor({ show, profileKey });
        setRsvped(serverState('rsvp'));
        setReposted(serverState('repost'));
    }

    const toggle = async (
        current: boolean,
        set: (v: boolean) => void,
        on: typeof rsvpShow,
        off: typeof unrsvpShow,
    ) => {
        if (!profile) return;
        const bandId = profile.type === 'band' ? profile.id : undefined;
        const venueId = profile.type === 'venue' ? profile.id : undefined;
        set(!current);
        try {
            await (current ? off : on)(show.id, profile.type, bandId, venueId);
        } catch {
            set(current);
        }
    };

    return {
        rsvped,
        reposted,
        toggleRsvp: () => toggle(rsvped, setRsvped, rsvpShow, unrsvpShow),
        toggleRepost: () => toggle(reposted, setReposted, repostShow, unrepostShow),
    };
}
