import axios from "axios"

export const url = "http://" + process.env.HOST + ":" + process.env.PORT
export const ditto = process.env.DITTO_URI_THINGS
const tokenAPI: string = Buffer.from(`${process.env.DITTO_USERNAME_API}:${process.env.DITTO_PASSWORD_API}`, 'utf8').toString('base64')

export const createThing = (thingId:string, data:any) => {
    return axios.put(ditto + "/api/2/things/" + thingId, data, { headers: { Authorization: `Basic ${tokenAPI}`, 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json'}})
}

export const getThingData = (thingId:string) => {
    return axios.get(ditto + "/api/2/things/" + thingId, { headers: { Authorization: `Basic ${tokenAPI}`, 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json'}})
}

export const deleteThing = (thingId:string) => {
    return axios.delete(ditto + "/api/2/things/" + thingId, { headers: { Authorization: `Basic ${tokenAPI}`, 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json'}})
}

// Teardown helper: a thing that is already gone (404) is the desired end state,
// so cleanup must not fail the suite on it. Any other error still surfaces.
export const cleanupThing = async (thingId:string) => {
    try {
        await deleteThing(thingId)
    } catch (e) {
        if (!(axios.isAxiosError(e) && e.response?.status === 404)) throw e
    }
}

export const checkError = (e: any, status: number, data?: any) => {
    if(axios.isAxiosError(e) && e.response) {
        expect(e.response.status).toBe(status)
        if (data) expect(e.response.data).toStrictEqual(data)
    } else {
        throw e
    }
}

export const checkData = async (thingId: string, data: any) => {
    let check = await getThingData(thingId)
    expect(check).toBeTruthy()
    if (!data.hasOwnProperty("thingId")) data = { thingId: thingId, ...data }
    expect(check.data).toStrictEqual(data)
}

export const attributes_data = {
    name: "Automatic test from extended api"
}

const policyId = process.env.TEST_POLICY_ID || "default:basic_policy"

export const rest_data = {
    policyId,
    features: {
        feature1: {
            properties: {
                value: 1
            }
        }
    }
}

export const data = {
    ...rest_data,
    attributes: attributes_data
}

export const attributes_data2 = {
    name: "Automatic test from extended api"
}

export const rest_data2 = {
    policyId,
    features: {
        feature2: {
            properties: {
                value: 1
            }
        }
    }  
}

export const data2 = {
    ...rest_data2,
    attributes: attributes_data2
}

export const newAttribute = {
    test: "test"
}

export const newFeature = {
    feature3: {
        properties: {
            value: 2
        }
    }
}