// Curated list of ~50 reliable finance news RSS feeds (global + India emphasis).
// Used by the news fetcher so the globe is built from many real sources, not one site.
export type NewsCategory =
  | 'global-wire'
  | 'us-markets'
  | 'india-markets'
  | 'crypto'
  | 'commodities'
  | 'forex-macro'
  | 'business'

export interface NewsSource {
  name: string
  url: string
  category: NewsCategory
}

export const NEWS_SOURCES: NewsSource[] = [
  // Global wires
  { name: 'Bloomberg Markets', url: 'https://feeds.bloomberg.com/markets/news.rss', category: 'global-wire' },
  { name: 'Financial Times', url: 'https://www.ft.com/news-feed?format=rss', category: 'global-wire' },
  { name: 'CNBC Top News', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', category: 'global-wire' },
  { name: 'MarketWatch Top', url: 'https://feeds.marketwatch.com/marketwatch/topstories/', category: 'global-wire' },
  { name: 'Yahoo Finance', url: 'https://finance.yahoo.com/news/rssindex', category: 'global-wire' },
  { name: 'Investing.com News', url: 'https://www.investing.com/rss/news.rss', category: 'global-wire' },
  { name: 'Seeking Alpha', url: 'https://seekingalpha.com/feed.xml', category: 'global-wire' },
  { name: 'Wall Street Journal Markets', url: 'https://feeds.a.dj.com/rss/RSSMarketsMain.xml', category: 'global-wire' },
  { name: 'Reuters (Google News)', url: 'https://news.google.com/rss/search?q=when:24h+site:reuters.com+finance&hl=en-US&gl=US&ceid=US:en', category: 'global-wire' },
  { name: 'Barron’s', url: 'https://www.barrons.com/xml/rss/1003.xml', category: 'global-wire' },
  { name: 'Forbes Markets', url: 'https://www.forbes.com/markets/feed/', category: 'global-wire' },
  { name: 'Financial Times Markets', url: 'https://www.ft.com/markets?format=rss', category: 'global-wire' },
  { name: 'MarketWatch Top Stories', url: 'https://www.marketwatch.com/rss/topstories', category: 'global-wire' },
  { name: 'Google News Finance', url: 'https://news.google.com/rss/search?q=finance+markets', category: 'global-wire' },

  // US markets
  { name: 'CNBC Markets', url: 'https://www.cnbc.com/id/10000664/device/rss/rss.html', category: 'us-markets' },
  { name: 'CNBC Investing', url: 'https://www.cnbc.com/id/10001147/device/rss/rss.html', category: 'us-markets' },
  { name: 'WSJ Business', url: 'https://www.wsj.com/xml/rss/3_7014.xml', category: 'us-markets' },
  { name: 'Motley Fool', url: 'https://www.fool.com/investing-news/rss', category: 'us-markets' },
  { name: 'Seeking Alpha Market Currents', url: 'https://seekingalpha.com/news/top-news/feed', category: 'us-markets' },
  { name: 'Bloomberg Technology', url: 'https://feeds.bloomberg.com/technology/news.rss', category: 'us-markets' },
  { name: 'Benzinga', url: 'https://www.benzinga.com/feed', category: 'us-markets' },
  { name: 'MarketWatch US Markets', url: 'https://www.marketwatch.com/rss/markets', category: 'us-markets' },

  // India markets
  { name: 'Economic Times', url: 'https://economictimes.indiatimes.com/rssfeedsdefault.cms', category: 'india-markets' },
  { name: 'Mint Markets', url: 'https://www.livemint.com/rss/markets', category: 'india-markets' },
  { name: 'Mint Money', url: 'https://www.livemint.com/rss/money', category: 'india-markets' },
  { name: 'Business Standard Markets', url: 'https://www.business-standard.com/rss/markets-106.rss', category: 'india-markets' },
  { name: 'Business Standard Companies', url: 'https://www.business-standard.com/rss/companies-104.rss', category: 'india-markets' },
  { name: 'Business Standard Economy', url: 'https://www.business-standard.com/rss/economy-102.rss', category: 'india-markets' },
  { name: 'Moneycontrol Market Reports', url: 'https://www.moneycontrol.com/rss/marketreports.xml', category: 'india-markets' },
  { name: 'Moneycontrol Latest', url: 'https://www.moneycontrol.com/rss/latestnews.xml', category: 'india-markets' },
  { name: 'NDTV Profit', url: 'https://www.ndtvprofit.com/stories.rss', category: 'india-markets' },
  { name: 'CNBC-TV18', url: 'https://www.cnbctv18.com/rss', category: 'india-markets' },
  { name: 'Zee Business', url: 'https://www.zeebiz.com/rss/latest-news.xml', category: 'india-markets' },
  { name: 'Business Standard Finance', url: 'https://www.business-standard.com/rss/finance-103.rss', category: 'india-markets' },
  { name: 'Economic Times Markets', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', category: 'india-markets' },
  { name: 'LiveMint Latest', url: 'https://www.livemint.com/rss/latest', category: 'india-markets' },
  { name: 'Moneycontrol Stocks', url: 'https://www.moneycontrol.com/rss/stocks.xml', category: 'india-markets' },

  // Crypto
  { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss', category: 'crypto' },
  { name: 'Cointelegraph', url: 'https://cointelegraph.com/rss', category: 'crypto' },
  { name: 'The Block', url: 'https://www.theblock.co/rss.xml', category: 'crypto' },
  { name: 'Business Standard Crypto', url: 'https://www.business-standard.com/rss/markets/cryptocurrency-10622.rss', category: 'crypto' },
  { name: 'Bitcoin Magazine', url: 'https://bitcoinmagazine.com/.rss/full/', category: 'crypto' },
  { name: 'CryptoPotato', url: 'https://cryptopotato.com/feed/', category: 'crypto' },

  // Commodities
  { name: 'Kitco News', url: 'https://www.kitco.com/rss/', category: 'commodities' },
  { name: 'OilPrice', url: 'https://oilprice.com/rss/', category: 'commodities' },
  { name: 'Investing.com Commodities', url: 'https://www.investing.com/rss/news_3.rss', category: 'commodities' },
  { name: 'DailyFX Commodities', url: 'https://www.dailyfx.com/feeds/commodities', category: 'commodities' },

  // Forex / Macro
  { name: 'FXStreet News', url: 'https://www.fxstreet.com/rss/news', category: 'forex-macro' },
  { name: 'FXStreet Analysis', url: 'https://www.fxstreet.com/rss/analysis', category: 'forex-macro' },
  { name: 'Trading Economics', url: 'https://tradingeconomics.com/rss', category: 'forex-macro' },
  { name: 'Investing.com Forex', url: 'https://www.investing.com/rss/news_25.rss', category: 'forex-macro' },
  { name: 'ForexLive', url: 'https://www.forexlive.com/feed/', category: 'forex-macro' },
  { name: 'DailyFX', url: 'https://www.dailyfx.com/rss', category: 'forex-macro' },

  // Business
  { name: 'Bloomberg Businessweek', url: 'https://feeds.bloomberg.com/businessweek/news.rss', category: 'business' },
  { name: 'Forbes Business', url: 'https://www.forbes.com/business/feed/', category: 'business' },
  { name: 'Financial Times Companies', url: 'https://www.ft.com/companies?format=rss', category: 'business' },
  { name: 'MarketWatch Investing', url: 'https://feeds.marketwatch.com/marketwatch/investing/', category: 'business' },
]
