import {SuiGrpcClient} from '@mysten/sui/grpc';
import {walrus,blobIdFromInt} from '@mysten/walrus';
import {bcs} from '@mysten/sui/bcs';
import type {EvidenceStorage,PrismaClient} from '@prisma/client';
const client=new SuiGrpcClient({network:'testnet',baseUrl:'https://fullnode.testnet.sui.io:443'}).$extend(walrus());
type Descriptor=Pick<EvidenceStorage,'blobId'|'rootHash'|'size'|'epochs'>;
export const storageProvider={
 async purchase(d:Descriptor,owner:string){
  const tx=client.walrus.registerBlobTransaction({owner,blobId:d.blobId,rootHash:Buffer.from(d.rootHash,'base64'),size:d.size,epochs:d.epochs,deletable:false});
  tx.setSender(owner);
  return tx.toJSON({client});
 },
 async certify(d:EvidenceStorage,certificate:string,owner:string){
  if(!d.objectId)throw Error('Registration pending');
  const tx=client.walrus.certifyBlobTransaction({blobId:d.blobId,blobObjectId:d.objectId,deletable:false,certificate});
  tx.setSender(owner);
  return tx.toJSON({client});
 },
 async observe(d:EvidenceStorage){
  if(!d.objectId)return {health:'PENDING'};
  const [blob,{epoch}]=await Promise.all([client.walrus.getBlobObject(d.objectId),client.walrus.stakingState()]);
  if(blob.id!==d.objectId||blobIdFromInt(blob.blob_id)!==d.blobId||blob.deletable||Number(blob.size)!==d.size)return {health:'INTEGRITY_FAILED'};
  const endEpoch=blob.storage.end_epoch;
  if(endEpoch<=epoch)return {health:'EXPIRED',endEpoch,epoch};
  if(blob.certified_epoch===null||blob.certified_epoch>epoch||blob.storage.start_epoch>epoch)return {health:'PENDING',endEpoch,epoch};
  return {health:endEpoch-epoch<=3?'EXPIRING':'CERTIFIED',endEpoch,epoch};
 },
 async renew(d:EvidenceStorage,endEpoch:number,owner:string){
  const status=await storageProvider.observe(d);
  if(!d.objectId||!['EXPIRING','CERTIFIED'].includes(status.health)||endEpoch<=(status.endEpoch??0))throw Error('Storage cannot be extended');
  const tx=await client.walrus.extendBlobTransaction({blobObjectId:d.objectId,endEpoch});
  tx.setSender(owner);
  return tx.toJSON({client});
 },
 async network(){return {type:await client.walrus.getBlobType(),epoch:(await client.walrus.stakingState()).epoch};}
};
export const blobLayout=bcs.struct('Blob',{id:bcs.Address,registered_epoch:bcs.u32(),blob_id:bcs.u256(),size:bcs.u64(),
 encoding_type:bcs.u8(),certified_epoch:bcs.option(bcs.u32()),storage:bcs.struct('Storage',{id:bcs.Address,start_epoch:bcs.u32(),end_epoch:bcs.u32(),storage_size:bcs.u64()}),deletable:bcs.bool()});
export async function verifyStorage(d:EvidenceStorage,certifying:boolean,outputs:({address:string;asMoveObject?:{contents:{type:{repr:string};bcs:string}}}|null)[]){
 const network=await storageProvider.network();
 for(const output of outputs){
  if(!output?.asMoveObject||output.asMoveObject.contents.type.repr!==network.type)continue;
  const blob=blobLayout.fromBase64(output.asMoveObject.contents.bcs);
  if(blob.id!==output.address||blobIdFromInt(blob.blob_id)!==d.blobId||blob.deletable||Number(blob.size)!==d.size||
    blob.storage.end_epoch<=network.epoch||blob.storage.start_epoch>network.epoch||
    blob.storage.end_epoch-blob.registered_epoch<d.epochs)continue;
  if(certifying&&(blob.id!==d.objectId||blob.certified_epoch===null||blob.certified_epoch>network.epoch))continue;
  return {objectId:blob.id,endEpoch:blob.storage.end_epoch};
 }
}

export async function monitorStorage(db:PrismaClient){
 const cutoff=new Date(Date.now()-3600000);
 const rows=await db.evidenceStorage.findMany({where:{objectId:{not:null},OR:[{checkedAt:null},{checkedAt:{lt:cutoff}}]},
   orderBy:[{checkedAt:{sort:'asc',nulls:'first'}},{uploadId:'asc'}],take:10});
 for(const row of rows){
   const observation=await storageProvider.observe(row).catch(()=>({health:'UNAVAILABLE'}));
   await db.evidenceStorage.updateMany({where:{uploadId:row.uploadId,checkedAt:row.checkedAt,endEpoch:row.endEpoch},
     data:{health:observation.health,checkedAt:new Date()}});
 }
}
