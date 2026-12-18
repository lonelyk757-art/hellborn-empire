const cards = [ ["📂","DEVIL VAULT","Your unlocked files and personal library."], ["🕷️","REFERRAL NETWORK","Unlock releases through qualified referrals."], ["🎁","DEVIL DROPS","Limited releases, events and giveaways."], ["📨","REQUEST BOARD","Ask the community for resources."] ];
export default function Home() {
  const bot = process.env.NEXT_PUBLIC_BOT_USERNAME;
  return <main className="wrap"><nav><b>𓃵</b> THE HELLBORN EMPIRE <span>● NETWORK FOUNDATION</span></nav>
    <header><small>THE DEVIL'S FILE NETWORK</small><h1>𓆤 THE HELLBORN<br/><i>EMPIRE</i> 𓃵</h1><p>Discover resources. Unlock releases. Build your place in the network.</p>
      <a href={bot ? `https://t.me/${bot}?start=web` : "https://t.me/"} target="_blank" rel="noreferrer">OPEN TELEGRAM BOT ↗</a><p className="hint">Open the bot, press Start, then use its Mini App button to access your dashboard.</p></header>
    <section>{cards.map(([icon,title,desc])=><article key={title}><strong>{icon}</strong><h2>{title}</h2><p>{desc}</p></article>)}</section>
    <footer>𓆤 THE HELLBORN EMPIRE <span>LEGACY OVER ATTENTION. PURPOSE OVER NOISE.</span></footer></main>;
}
