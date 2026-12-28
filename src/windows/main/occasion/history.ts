/** Original event dates. Source links are citation metadata only. */
export interface HistoryEntry {
  readonly id: string;
  readonly day: string;
  readonly year: number;
  readonly scene: 'cinema' | 'sky' | 'design' | 'sound' | 'computing';
  readonly title: Readonly<Record<'zh-CN' | 'en-US' | 'ja-JP', string>>;
  readonly source: string;
  readonly sourceName: string;
}

function entry(value: HistoryEntry): HistoryEntry {
  Object.freeze(value.title);
  return Object.freeze(value);
}

export const history: readonly HistoryEntry[] = Object.freeze([
  entry({
    id: 'arpanet-tcp-ip', day: '01-01', year: 1983, scene: 'computing',
    title: {
      'zh-CN': '阿帕网从 NCP 切换至 TCP/IP',
      'en-US': 'ARPANET switches from NCP to TCP/IP',
      'ja-JP': 'ARPANETがNCPからTCP/IPへ移行',
    },
    source: 'https://www.internetsociety.org/internet/history-internet/brief-history-internet/',
    sourceName: 'Internet Society',
  }),
  entry({
    id: 'luna-one-launch', day: '01-02', year: 1959, scene: 'sky',
    title: {
      'zh-CN': '月球1号探测器发射升空',
      'en-US': 'The Luna 1 probe launches toward the Moon',
      'ja-JP': '月探査機ルナ1号が打ち上げられる',
    },
    source: 'https://www.nasa.gov/history/60-years-ago-luna-2-makes-impact-in-moon-race/',
    sourceName: 'NASA',
  }),
  entry({
    id: 'change-four-landing', day: '01-03', year: 2019, scene: 'sky',
    title: {
      'zh-CN': '嫦娥四号在月球背面软着陆',
      'en-US': 'Chang’e 4 lands on the far side of the Moon',
      'ja-JP': '嫦娥4号が月の裏側に軟着陸',
    },
    source: 'https://www.cnsa.gov.cn/n6759533/c6805034/content.html',
    sourceName: 'China National Space Administration',
  }),
  entry({
    id: 'burj-khalifa-opening', day: '01-04', year: 2010, scene: 'design',
    title: {
      'zh-CN': '迪拜哈利法塔正式揭幕',
      'en-US': 'Dubai inaugurates the Burj Khalifa',
      'ja-JP': 'ドバイでブルジュ・ハリファの開業式が開かれる',
    },
    source: 'https://bk.emaar.com/en/assets/FACT-SHEET.pdf',
    sourceName: 'Emaar',
  }),
  entry({
    id: 'golden-gate-construction', day: '01-05', year: 1933, scene: 'design',
    title: {
      'zh-CN': '金门大桥开工建设',
      'en-US': 'Construction begins on the Golden Gate Bridge',
      'ja-JP': 'ゴールデンゲートブリッジの建設が始まる',
    },
    source: 'https://www.goldengate.org/bridge/history-research/bridge-construction/construction/',
    sourceName: 'Golden Gate Bridge District',
  }),
  entry({
    id: 'speedwell-telegraph', day: '01-06', year: 1838, scene: 'computing',
    title: {
      'zh-CN': '斯皮德韦尔工厂演示电磁电报机',
      'en-US': 'An electromagnetic telegraph is demonstrated at Speedwell',
      'ja-JP': 'スピードウェル工場で電磁式電信機を実演',
    },
    source: 'https://npgallery.nps.gov/GetAsset/4403d668-632b-4060-ae37-201cdc90fec8',
    sourceName: 'National Park Service',
  }),
  entry({
    id: 'jupiter-lights', day: '01-07', year: 1610, scene: 'sky',
    title: {
      'zh-CN': '伽利略在木星旁观测到三个光点',
      'en-US': 'Galileo spots three points of light beside Jupiter',
      'ja-JP': 'ガリレオが木星のそばに三つの光点を観測',
    },
    source: 'https://www.nasa.gov/general/415-years-ago-astronomer-galileo-discovers-jupiters-moons/',
    sourceName: 'NASA',
  }),

  entry({
    id: 'eniac-unveiling', day: '02-14', year: 1946, scene: 'computing',
    title: {
      'zh-CN': '宾夕法尼亚大学公开展示 ENIAC 计算机',
      'en-US': 'The University of Pennsylvania unveils the ENIAC computer',
      'ja-JP': 'ペンシルベニア大学でコンピューターENIACを公開',
    },
    source: 'https://www.computerhistory.org/tdih/February/14/',
    sourceName: 'Computer History Museum',
  }),
  entry({
    id: 'phonograph-patent', day: '02-19', year: 1878, scene: 'sound',
    title: {
      'zh-CN': '爱迪生的留声机获美国专利',
      'en-US': 'Edison’s phonograph receives a US patent',
      'ja-JP': 'エジソンの蓄音機が米国特許を取得',
    },
    source: 'https://www.loc.gov/collections/edison-company-motion-pictures-and-sound-recordings/articles-and-essays/history-of-edison-sound-recordings/history-of-the-cylinder-phonograph/',
    sourceName: 'Library of Congress',
  }),

  entry({
    id: 'telephone-speech', day: '03-10', year: 1876, scene: 'sound',
    title: {
      'zh-CN': '贝尔的声音通过电话传到助手耳中',
      'en-US': 'Bell’s assistant hears him speak over the telephone',
      'ja-JP': 'ベルの声が電話を通じて助手に届く',
    },
    source: 'https://www.loc.gov/everyday-mysteries/categories/technology/item/who-is-credited-with-inventing-the-telephone',
    sourceName: 'Library of Congress',
  }),
  entry({
    id: 'nausicaa-japan', day: '03-11', year: 1984, scene: 'cinema',
    title: {
      'zh-CN': '动画电影《风之谷》在日本上映',
      'en-US': 'Nausicaä of the Valley of the Wind opens in Japan',
      'ja-JP': 'アニメ映画『風の谷のナウシカ』が日本で公開',
    },
    source: 'https://www.ghibli.jp/works/nausicaa/',
    sourceName: 'Studio Ghibli',
  }),
  entry({
    id: 'national-gallery-dedication', day: '03-17', year: 1941, scene: 'design',
    title: {
      'zh-CN': '美国国家美术馆举行落成典礼',
      'en-US': 'The National Gallery of Art is dedicated in Washington',
      'ja-JP': 'ワシントンのナショナル・ギャラリーで落成式',
    },
    source: 'https://www.nga.gov/about-us/our-history',
    sourceName: 'National Gallery of Art',
  }),

  entry({
    id: 'vostok-one', day: '04-12', year: 1961, scene: 'sky',
    title: {
      'zh-CN': '东方一号载人飞船升空',
      'en-US': 'Vostok 1 lifts off with a cosmonaut aboard',
      'ja-JP': '有人宇宙船ボストーク1号が打ち上げられる',
    },
    source: 'https://www.esa.int/articles/about-us/who-we-are/history/the-flight-of-vostok-1',
    sourceName: 'European Space Agency',
  }),
  entry({
    id: 'paris-impressionists', day: '04-15', year: 1874, scene: 'design',
    title: {
      'zh-CN': '首届印象派画展在巴黎开幕',
      'en-US': 'The first Impressionist exhibition opens in Paris',
      'ja-JP': 'パリで第1回印象派展が開幕',
    },
    source: 'https://www.musee-orsay.fr/en/program/whats-on/exhibitions/tonight-impressionists-paris-1874',
    sourceName: 'Musée d’Orsay',
  }),
  entry({
    id: 'web-public-domain', day: '04-30', year: 1993, scene: 'computing',
    title: {
      'zh-CN': '欧洲核子研究中心将万维网软件置于公有领域',
      'en-US': 'CERN releases web software into the public domain',
      'ja-JP': 'CERNがウェブのソフトウェアをパブリックドメインに公開',
    },
    source: 'https://home.cern/science/computing/the-birth-of-the-web/licensing-web',
    sourceName: 'CERN',
  }),

  entry({
    id: 'carnegie-opening-concert', day: '05-05', year: 1891, scene: 'sound',
    title: {
      'zh-CN': '纽约卡内基音乐厅举办开幕音乐会',
      'en-US': 'New York’s Carnegie Hall opens with a concert',
      'ja-JP': 'ニューヨークのカーネギーホールで開館記念演奏会',
    },
    source: 'https://www.carnegiehall.org/uploadedFiles/Resources_and_Components/PDF/Press/Carnegie_Hall_Media_Kit.pdf',
    sourceName: 'Carnegie Hall',
  }),
  entry({
    id: 'academy-awards-banquet', day: '05-16', year: 1929, scene: 'cinema',
    title: {
      'zh-CN': '首届奥斯卡颁奖典礼在好莱坞举行',
      'en-US': 'Hollywood hosts the first Academy Awards banquet',
      'ja-JP': 'ハリウッドで第1回アカデミー賞授賞式を開催',
    },
    source: 'https://www.oscars.org/oscars/ceremonies/1929',
    sourceName: 'Academy of Motion Picture Arts and Sciences',
  }),
  entry({
    id: 'washington-baltimore-telegraph', day: '05-24', year: 1844, scene: 'computing',
    title: {
      'zh-CN': '电报从华盛顿传到巴尔的摩',
      'en-US': 'A telegraph message travels from Washington to Baltimore',
      'ja-JP': '電信でワシントンからボルティモアへメッセージを送信',
    },
    source: 'https://www.loc.gov/collections/samuel-morse-papers/articles-and-essays/invention-of-the-telegraph/',
    sourceName: 'Library of Congress',
  }),

  entry({
    id: 'hayabusa-capsule', day: '06-13', year: 2010, scene: 'sky',
    title: {
      'zh-CN': '隼鸟号返回舱在澳大利亚着陆',
      'en-US': 'Hayabusa’s return capsule lands in Australia',
      'ja-JP': '小惑星探査機「はやぶさ」の帰還カプセルが豪州に着陸',
    },
    source: 'https://www.jaxa.jp/press/2010/06/20100614_hayabusa6_e.html',
    sourceName: 'JAXA',
  }),
  entry({
    id: 'manchester-baby', day: '06-21', year: 1948, scene: 'computing',
    title: {
      'zh-CN': '曼彻斯特的“宝贝”计算机运行首个程序',
      'en-US': 'Manchester’s Baby computer runs its first program',
      'ja-JP': 'マンチェスターの計算機「ベビー」が最初のプログラムを実行',
    },
    source: 'https://www.manchester.ac.uk/about/news/oh-baby-first-photograph-of-early-modern-computer/',
    sourceName: 'University of Manchester',
  }),

  entry({
    id: 'walkman-debut', day: '07-01', year: 1979, scene: 'sound',
    title: {
      'zh-CN': '索尼首款随身听在日本上市',
      'en-US': 'Sony releases the first Walkman in Japan',
      'ja-JP': 'ソニーが初代ウォークマンを日本で発売',
    },
    source: 'https://www.sony.com/ja/SonyInfo/News/Press/199907/99-059/',
    sourceName: 'Sony',
  }),
  entry({
    id: 'night-watch-research', day: '07-08', year: 2019, scene: 'design',
    title: {
      'zh-CN': '荷兰国立博物馆启动《夜巡》研究计划',
      'en-US': 'The Rijksmuseum begins its study of The Night Watch',
      'ja-JP': 'アムステルダム国立美術館で『夜警』の調査計画が始動',
    },
    source: 'https://www.rijksmuseum.nl/en/press/press-releases/operation-night-watch-to-start-at-the-rijksmuseum',
    sourceName: 'Rijksmuseum',
  }),
  entry({
    id: 'apollo-eleven-landing', day: '07-20', year: 1969, scene: 'sky',
    title: {
      'zh-CN': '阿波罗11号“鹰”号登月舱降落在月球静海',
      'en-US': 'Apollo 11’s Eagle lands in the Moon’s Sea of Tranquility',
      'ja-JP': 'アポロ11号の月着陸船イーグルが「静かの海」に着陸',
    },
    source: 'https://nssdc.gsfc.nasa.gov/planetary/lunar/apollo11info.html',
    sourceName: 'NASA',
  }),
  entry({
    id: 'flowers-and-trees', day: '07-30', year: 1932, scene: 'cinema',
    title: {
      'zh-CN': '彩色动画短片《花与树》上映',
      'en-US': 'The Technicolor short Flowers and Trees reaches cinemas',
      'ja-JP': 'テクニカラーの短編アニメ『花と木』が公開',
    },
    source: 'https://d23.com/a-to-z/flowers-and-trees-film/',
    sourceName: 'D23',
  }),

  entry({
    id: 'castle-in-the-sky', day: '08-02', year: 1986, scene: 'cinema',
    title: {
      'zh-CN': '动画电影《天空之城》在日本上映',
      'en-US': 'Castle in the Sky opens in Japanese cinemas',
      'ja-JP': 'アニメ映画『天空の城ラピュタ』が日本で公開',
    },
    source: 'https://www.ghibli.jp/works/laputa/',
    sourceName: 'Studio Ghibli',
  }),
  entry({
    id: 'louvre-public-opening', day: '08-10', year: 1793, scene: 'design',
    title: {
      'zh-CN': '卢浮宫向公众开放艺术藏品',
      'en-US': 'The Louvre opens its art museum to the public',
      'ja-JP': 'ルーヴル美術館が一般公開を開始',
    },
    source: 'https://www.louvre.fr/en/explore/the-palace/italian-painting-in-perspective',
    sourceName: 'Musée du Louvre',
  }),
  entry({
    id: 'daguerreotype-process', day: '08-19', year: 1839, scene: 'design',
    title: {
      'zh-CN': '银版摄影法的步骤在巴黎公开',
      'en-US': 'The daguerreotype process is explained in Paris',
      'ja-JP': 'パリで銀板写真の撮影方法が公開される',
    },
    source: 'https://www.metmuseum.org/essays/daguerre-1787-1851-and-the-invention-of-photography',
    sourceName: 'The Metropolitan Museum of Art',
  }),

  entry({
    id: 'ipod-nano-introduction', day: '09-07', year: 2005, scene: 'sound',
    title: {
      'zh-CN': '苹果发布袖珍音乐播放器 iPod nano',
      'en-US': 'Apple introduces the pocket-sized iPod nano music player',
      'ja-JP': 'アップルが小型音楽プレーヤーiPod nanoを発表',
    },
    source: 'https://www.apple.com/newsroom/2005/09/07Apple-Introduces-iPod-nano/',
    sourceName: 'Apple',
  }),
  entry({
    id: 'ibm-ramac-system', day: '09-13', year: 1956, scene: 'computing',
    title: {
      'zh-CN': 'IBM 推出磁盘计算机 305 RAMAC',
      'en-US': 'IBM unveils its 305 RAMAC computer with disk storage',
      'ja-JP': 'IBMが磁気ディスク搭載の305 RAMACを発表',
    },
    source: 'https://archive.computerhistory.org/resources/access/text/2011/09/102716418-05-01-acc.pdf',
    sourceName: 'Computer History Museum',
  }),
  entry({
    id: 'cannes-magic-lantern', day: '09-20', year: 1946, scene: 'cinema',
    title: {
      'zh-CN': '戛纳电影节首日节目册绘有幻灯机',
      'en-US': 'A magic lantern illustrates Cannes’ opening-day program',
      'ja-JP': 'カンヌ映画祭初日のプログラムに幻灯機の挿絵が登場',
    },
    source: 'https://www.festival-cannes.com/en/2019/the-1946-festival-de-cannes-programme/',
    sourceName: 'Festival de Cannes',
  }),

  entry({
    id: 'jazz-singer-premiere', day: '10-06', year: 1927, scene: 'sound',
    title: {
      'zh-CN': '《爵士歌手》首映，片中有同步对白',
      'en-US': 'The Jazz Singer premieres with synchronized dialogue',
      'ja-JP': '映画『ジャズ・シンガー』が音声付きのせりふを交えて初公開',
    },
    source: 'https://www.loc.gov/static/programs/national-film-preservation-board/documents/jazz_singer.pdf',
    sourceName: 'Library of Congress',
  }),
  entry({
    id: 'palace-museum-opening', day: '10-10', year: 1925, scene: 'design',
    title: {
      'zh-CN': '北京故宫博物院在乾清门举行开幕典礼',
      'en-US': 'Beijing’s Palace Museum holds its opening at Qianqing Gate',
      'ja-JP': '北京の故宮博物院が乾清門で開館式を開催',
    },
    source: 'https://www.dpm.org.cn/classify_detail/156833.html',
    sourceName: 'The Palace Museum',
  }),
  entry({
    id: 'sydney-opera-house', day: '10-20', year: 1973, scene: 'design',
    title: {
      'zh-CN': '悉尼歌剧院正式开幕',
      'en-US': 'Sydney Opera House opens on the harbour',
      'ja-JP': 'シドニー・オペラハウスが開館',
    },
    source: 'https://www.sydneyoperahouse.com/our-story/50-years-extraordinary-moments',
    sourceName: 'Sydney Opera House',
  }),
  entry({
    id: 'optical-theatre', day: '10-28', year: 1892, scene: 'cinema',
    title: {
      'zh-CN': '巴黎格雷万博物馆放映手绘动画',
      'en-US': 'Hand-painted animation lights up the Musée Grévin in Paris',
      'ja-JP': 'パリのグレヴァン美術館で手描きアニメーションを上映',
    },
    source: 'https://www.cinematheque.fr/intervention/1428',
    sourceName: 'La Cinémathèque française',
  }),

  entry({
    id: 'old-mill-camera', day: '11-05', year: 1937, scene: 'cinema',
    title: {
      'zh-CN': '《老磨坊》用多层摄影机呈现景深',
      'en-US': 'The Old Mill debuts Disney’s multiplane animation camera',
      'ja-JP': 'ディズニーが『風車小屋のシンフォニー』で多層撮影台を披露',
    },
    source: 'https://d23.com/this-day/the-old-mill-premieres/',
    sourceName: 'D23',
  }),
  entry({
    id: 'moma-first-show', day: '11-07', year: 1929, scene: 'design',
    title: {
      'zh-CN': '纽约现代艺术博物馆开办首场展览',
      'en-US': 'New York’s Museum of Modern Art opens its first exhibition',
      'ja-JP': 'ニューヨーク近代美術館で最初の展覧会が開幕',
    },
    source: 'https://www.moma.org/calendar/exhibitions/1767',
    sourceName: 'The Museum of Modern Art',
  }),
  entry({
    id: 'steamboat-willie-sound', day: '11-18', year: 1928, scene: 'sound',
    title: {
      'zh-CN': '《汽船威利号》在纽约首映，声画同步',
      'en-US': 'Steamboat Willie premieres in New York with synchronized sound',
      'ja-JP': '音と動きを同期させた『蒸気船ウィリー』がニューヨークで初公開',
    },
    source: 'https://www.waltdisney.org/blog/birth-mouse',
    sourceName: 'The Walt Disney Family Museum',
  }),
  entry({
    id: 'toy-story-release', day: '11-22', year: 1995, scene: 'cinema',
    title: {
      'zh-CN': '全电脑动画长片《玩具总动员》上映',
      'en-US': 'Toy Story brings feature-length computer animation to cinemas',
      'ja-JP': 'フルCG長編アニメ『トイ・ストーリー』が劇場公開',
    },
    source: 'https://thewaltdisneycompany.com/news/toy-story-pixar-history/',
    sourceName: 'The Walt Disney Company',
  }),

  entry({
    id: 'snow-white-premiere', day: '12-21', year: 1937, scene: 'cinema',
    title: {
      'zh-CN': '动画长片《白雪公主和七个小矮人》首映',
      'en-US': 'Snow White and the Seven Dwarfs premieres in Los Angeles',
      'ja-JP': '長編アニメ『白雪姫』がロサンゼルスで初公開',
    },
    source: 'https://d23.com/walt-disney-archives-presents-step-in-time-at-d23-expo-2022/',
    sourceName: 'D23',
  }),
  entry({
    id: 'apollo-eight-earthrise', day: '12-24', year: 1968, scene: 'sky',
    title: {
      'zh-CN': '阿波罗8号拍下《地出》',
      'en-US': 'Apollo 8 captures Earth rising above the lunar horizon',
      'ja-JP': 'アポロ8号が月の地平線から昇る地球を撮影',
    },
    source: 'https://science.nasa.gov/resource/apollo-8s-iconic-earthrise/',
    sourceName: 'NASA',
  }),
  entry({
    id: 'webb-launch', day: '12-25', year: 2021, scene: 'sky',
    title: {
      'zh-CN': '韦布空间望远镜从法属圭亚那升空',
      'en-US': 'The Webb telescope lifts off from French Guiana',
      'ja-JP': 'ウェッブ宇宙望遠鏡が仏領ギアナから打ち上げられる',
    },
    source: 'https://science.nasa.gov/mission/webb/launch/',
    sourceName: 'NASA',
  }),
  entry({
    id: 'kelly-gang-melbourne', day: '12-26', year: 1906, scene: 'cinema',
    title: {
      'zh-CN': '电影《凯利帮的故事》在墨尔本上映',
      'en-US': 'The Story of the Kelly Gang opens in Melbourne',
      'ja-JP': '映画『ケリー・ギャングの物語』がメルボルンで公開',
    },
    source: 'https://www.nma.gov.au/defining-moments/resources/world-first-film',
    sourceName: 'National Museum of Australia',
  }),
  entry({
    id: 'apollo-eight-splashdown', day: '12-27', year: 1968, scene: 'sky',
    title: {
      'zh-CN': '阿波罗8号绕月后溅落太平洋',
      'en-US': 'Apollo 8 splashes down in the Pacific after orbiting the Moon',
      'ja-JP': '月を周回したアポロ8号が太平洋に着水',
    },
    source: 'https://www.nasa.gov/history/dec-27-1968-apollo-8-returns-from-the-moon/',
    sourceName: 'NASA',
  }),
  entry({
    id: 'lumiere-paris-screening', day: '12-28', year: 1895, scene: 'cinema',
    title: {
      'zh-CN': '卢米埃尔兄弟在巴黎公开放映电影，票价一法郎',
      'en-US': 'The Lumières hold a one-franc public film show in Paris',
      'ja-JP': 'リュミエール兄弟がパリで映画を一般公開、入場料は1フラン',
    },
    source: 'https://blog.scienceandmediamuseum.org.uk/the-lumiere-brothers-pioneers-of-cinema-and-colour-photography/',
    sourceName: 'National Science and Media Museum',
  }),
  entry({
    id: 'caltech-miniaturization', day: '12-29', year: 1959, scene: 'computing',
    title: {
      'zh-CN': '费曼在加州理工学院演讲，探讨微型化极限',
      'en-US': 'Feynman explores miniaturization in a Caltech lecture',
      'ja-JP': 'ファインマンがカリフォルニア工科大学で微小化の可能性を講演',
    },
    source: 'https://library.caltech.edu/blogs/news/A-Feynman-Fiftieth',
    sourceName: 'Caltech Library',
  }),
  entry({
    id: 'asakusa-ueno-subway', day: '12-30', year: 1927, scene: 'design',
    title: {
      'zh-CN': '东京地铁浅草至上野段开通',
      'en-US': 'Tokyo opens its subway line from Asakusa to Ueno',
      'ja-JP': '東京の地下鉄が浅草・上野間で開業',
    },
    source: 'https://www.tokyometro.jp/corporate/profile/history/index.html',
    sourceName: 'Tokyo Metro',
  }),
  entry({
    id: 'times-square-ball', day: '12-31', year: 1907, scene: 'design',
    title: {
      'zh-CN': '纽约时代广场首次降下跨年灯球',
      'en-US': 'Times Square lowers its first New Year’s Eve ball',
      'ja-JP': 'タイムズスクエアで初の年越しボールドロップ',
    },
    source: 'https://onetimessquare.com/new-years-eve-ball/history',
    sourceName: 'One Times Square',
  }),
]);
