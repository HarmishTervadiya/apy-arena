import { logger } from "./utils/logger.js";
import { Connection, Keypair } from "@solana/web3.js";
import * as anchor from "@coral-xyz/anchor";
import * as fs from "fs";
import * as path from "path";
import dotenv from "dotenv";

dotenv.config();

let idlPath = path.resolve(__dirname, "../idl/aegis.json");
if (!fs.existsSync(idlPath)) {
  idlPath = path.resolve(__dirname, "../../anchor/target/idl/aegis.json");
}

const idlRaw = fs.readFileSync(idlPath, "utf8");
export const IDL = JSON.parse(idlRaw);

export const connection = new Connection(
  process.env.RPC_URL || "http://127.0.0.1:8899",
  {
    commitment: "confirmed",
    wsEndpoint: process.env.WS_URL || undefined,
  },
);

let crankKeypairData: number[];
try {
  crankKeypairData = JSON.parse(process.env.CRANK_PRIVATE_KEY as string);
} catch (err: any) {
  logger.warn(
    `Could not parse CRANK_PRIVATE_KEY. Using a random keypair for now.`,
  );
  crankKeypairData = Array.from(Keypair.generate().secretKey);
}
export const crankKeypair = Keypair.fromSecretKey(
  new Uint8Array(crankKeypairData),
);

export const wallet = new anchor.Wallet(crankKeypair);
export const provider = new anchor.AnchorProvider(connection, wallet, {
  commitment: "confirmed",
});
anchor.setProvider(provider);

export const program = new anchor.Program(IDL, provider);
