import { NextRequest, NextResponse } from 'next/server';
import { getVideos } from '@/lib/db';
import { clampInt, isUuid } from '@/lib/request-guards';

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;
    const limit = clampInt(searchParams.get('limit'), 20, 1, 100);
    const offset = clampInt(searchParams.get('offset'), 0, 0, 100_000);
    const channelId = searchParams.get('channel') || undefined;
    if (channelId && !isUuid(channelId)) {
        return NextResponse.json({ error: 'Invalid channel id' }, { status: 400 });
    }

    try {
        const videos = await getVideos({ limit, offset, channelId });

        return NextResponse.json({
            videos,
            pagination: {
                limit,
                offset,
                hasMore: videos.length === limit,
            },
        });
    } catch (error) {
        console.error('API error:', error);
        return NextResponse.json(
            { error: 'Failed to fetch videos' },
            { status: 500 }
        );
    }
}
