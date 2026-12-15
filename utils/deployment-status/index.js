const fetch = require("node-fetch");
const chalk = require("chalk");
const moment = require("moment");
const log = console.log;

async function main() {
  const prodResponse = await fetch("https://cosmos.azure.com/version.json");
  const mpacResponse = await fetch("https://cosmos.azure.com/mpac/version.json");
  const commitsResponse = await fetch("https://api.github.com/repos/Azure/cosmos-explorer/commits");
  const prod = await prodResponse.json();
  const mpac = await mpacResponse.json();
  const commits = await commitsResponse.json();
  const prodDate = moment(prod.builtAt);
  const mpacDate = moment(mpac.builtAt);

  let color = "red";

  commits.forEach((commit) => {
    if (commit.sha === mpac.commit) {
      color = "yellow";
      log(chalk.keyword(color)(`\n=========== MPAC ${mpacDate.fromNow()} =============\n`));
    }
    if (commit.sha === prod.commit) {
      color = "green";
      log(chalk.keyword(color)(`\n============= PROD ${prodDate.fromNow()} =============\n`));
    }
    log(chalk.keyword(color)(commit.commit.message.split("\n")[0], commit.author.login, commit.sha));
  });
}

main();
