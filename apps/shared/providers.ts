import type { CredentialVault } from "../../src/modules/collection/index";
import { redditNativeRss } from '../../src/connectors/reddit/native-rss';
import { BlueskyAppViewContentConnector } from "../../src/connectors/bluesky/bluesky-appview-content.connector";
import { createApifyFetch } from "../../src/connectors/apify/apify-fetch";
import { resolveKaixConfig } from "../../src/connectors/reddit/kaix.config";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { webSource } from "../../src/connectors/web/sources";
import { scrapeBadger } from "../../src/connectors/x/scrapebadger";
import { twitterApis } from "../../src/connectors/x/twitterapis";

export function createProviders(vault: CredentialVault) {
    const apifyFetch = createApifyFetch(process.env);
    return [
      twitterApis(process.env, fetch, () => vault.getSecret("twitterapis")),
      scrapeBadger(process.env, fetch, () => vault.getSecret("scrapebadger")),
      webSource("newsnow"),
      webSource("feed"),
      redditNativeRss(process.env.SOURCE_NETWORK_ENABLED==='true'),
      redCrawler(process.env, apifyFetch, () => vault.getSecret("red_crawler")),
      new KaixContentConnector(
        {
          ...resolveKaixConfig(),
          getApiToken: () => vault.getSecret("kaix"),
        },
        apifyFetch,
      ),
      new BlueskyAppViewContentConnector({
        networkEnabled: process.env.SOURCE_NETWORK_ENABLED === "true",
      }),
    ];
}
