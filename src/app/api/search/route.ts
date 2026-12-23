import { NextRequest, NextResponse } from 'next/server';
import { searchVideos } from '@/lib/db';
import { clampInt } from '@/lib/request-guards';

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;
    const query = searchParams.get('q') || '';
    const limit = clampInt(searchParams.get('limit'), 20, 1, 100);
    const offset = clampInt(searchParams.get('offset'), 0, 0, 100_000);

    if (!query.trim()) {
        return NextResponse.json({
            videos: [],
            query: '',
            pagination: { limit, offset, hasMore: false },
        });
    }

    try {
        const videos = await searchVideos(query, { limit, offset });

        return NextResponse.json({
            videos,
            query,
            pagination: {
                limit,
                offset,
                hasMore: videos.length === limit,
            },
        });
    } catch (error) {
        console.error('Search API error:', error);
        return NextResponse.json(
            { error: 'Search failed' },
            { status: 500 }
        );
    }
}
