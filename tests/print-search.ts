// Run by db.test.ts in its own process, because EMBED_DIMS is read at import.
import { sql } from '@/lib/db';
import { hybridSearch } from '@/lib/search-server';

hybridSearch(process.argv[2])
    .then((videos) => console.log(videos.map((v) => v.youtube_id).join()))
    .finally(() => sql.end());
